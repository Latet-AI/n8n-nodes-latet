import type {
	IDataObject,
	IExecuteFunctions,
	IN8nHttpFullResponse,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IPairedItemData,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	CHECKED_TEXTS,
	MOST_TEXTS,
	appsUrl,
	batchSize,
	degradedOf,
	forgetCounts,
	hint,
	inBatches,
	leftoverSummary,
	maskFields,
	mayHoldFake,
	outputsOf,
	readsAnotherItem,
	refusal,
	requestBody,
	resultFields,
	resultsOf,
	scanFields,
	sharedShown,
	unguarded,
	unmaskFields,
	type Kind,
	type Operation,
} from './GenericFunctions';

const NOT_THE_API =
	"The answer is not the applications API's: is this the address of a Latet server?";
const UNGUARDED =
	'The Latet server does not report the fakes it could not restore: version 2 of this node needs Latet 0.18.0 or later';
const UNGUARDED_HINT =
	'Upgrade the Latet server, or use version 1 of this node, which does not check for them (a Latet node added before version 1.1.0 of the package is version 1).';
// A setting or a parameter that could not be read: fixed words, never n8n's own, which may quote what an expression
// read (an expression of the credentials too, which n8n resolves against the first item).
const NO_OPERATION = "The node's operation could not be read";
const NO_OPTIONS = "The node's options could not be read";
const NO_CREDENTIALS = 'The Latet API credentials could not be read';
const UNREADABLE_HINT =
	"Check its expression: the node it reads must have run, and n8n must be able to pair that node's item with this one (a Merge, an Aggregate, a loop or a Code node without pairedItem breaks the pairing).";
const CREDENTIALS_HINT =
	'Choose the Latet API credentials of this node, and check that n8n can open them.';
// A Masked Text expression that reads another item: fixed words, never the expression, which may hold a text.
const OTHER_ITEM =
	"Masked Text reads another item's masked text: take it from the same item with .item or .itemMatching($itemIndex), or turn on One Masked Text for All Items in the options";
const OTHER_ITEM_HINT =
	"An expression that reads another node's items by their place, with .first(), .last(), .all(...), .itemMatching(...) of another index or $node[...], or with $items(...), gives the items a masked text that is not their own, since a Filter or a failed item before this node moves the places, and an answer that names a customer by the first name alone would get another customer's real first name back. Read it as {{ $('Latet Mask').item.json.text }}, or {{ $('Latet Mask').itemMatching($itemIndex).json.text }}. Turn the option on only when every item was given the same masked text (a shared prompt, an answer split into items).";
const BATCH_SIZE = 'How many items go to the server in one call (1,000 at most)';

// Where version 2's parameters show (Masked Text, If a Fake May Be Left): in a node of version 2 or later.
const SINCE_VERSION_2 = { '@version': [{ _cnd: { gte: 2 } }] };
const BEFORE_VERSION_2 = { '@version': [{ _cnd: { lt: 2 } }] };

// A text of an item, on its way to the server.
interface Pending {
	index: number;
	text: string;
	kind: Kind;
	output: string; // the field its result's text goes to
	shown: string; // Unmask of version 2 with a Masked Text: the masked text the model was given ("" otherwise)
	shared: boolean; // its Masked Text is also that of an item of the run with another text
}

// What a call's answer writes: the fields of each text's item in order, or forget's counts; undefined when the
// answer is not the applications API's. `checked`: an Unmask of version 2, whose results say what may be left, and
// whose items say whether their Masked Text is another item's too (sharedMaskedText).
function writtenOf(
	operation: Operation,
	body: unknown,
	batch: Pending[],
	checked: boolean,
): IDataObject[] | { forgotten: number; unknown: number } | undefined {
	if (operation === 'forget') return forgetCounts(body);
	const results = resultsOf(body, batch.length);
	const degraded = operation === 'mask' ? degradedOf(body) : [];
	if (!results || !degraded) return undefined;
	const fields: IDataObject[] = [];
	for (const [n, result] of results.entries()) {
		const output = batch[n].output;
		const found =
			operation === 'scan'
				? scanFields(result)
				: operation === 'mask'
					? maskFields(result, output)
					: unmaskFields(result, output, checked);
		if (!found) return undefined;
		if (checked) found.sharedMaskedText = batch[n].shared;
		fields.push(degraded.length > 0 ? { ...found, degraded } : found);
	}
	return fields;
}

export class Latet implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Latet',
		name: 'latet',
		icon: { light: 'file:latet.svg', dark: 'file:latet.dark.svg' },
		group: ['transform'],
		// Version 2: Unmask's Masked Text, its Needs Review output and If a Fake May Be Left. Version 1 is as 1.0.0 made it.
		version: [1, 2],
		defaultVersion: 2,
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Find, mask and restore the personal data and secrets of texts with the applications API of a Latet server',
		defaults: {
			name: 'Latet',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: `={{(${outputsOf})($nodeVersion, $parameter.operation, ($parameter.options || {}).ifFakeMayBeLeft)}}`,
		// The workflow chooses the operation (noDataExpression), never the model; an Unmask given to an agent hands it
		// the very values masking keeps from it (the README says so).
		usableAsTool: true,
		credentials: [
			{
				name: 'latetApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Forget',
						value: 'forget',
						description: "Take values out of the API key's vault for good",
						action: 'Forget values',
					},
					{
						name: 'Mask',
						value: 'mask',
						description:
							'Replace the values of a text with fakes, the same fake for the same value every time',
						action: 'Mask a text',
					},
					{
						name: 'Scan',
						value: 'scan',
						description: 'Find where the values are in a text, keeping nothing',
						action: 'Scan a text',
					},
					{
						name: 'Unmask',
						value: 'unmask',
						description: 'Put the real values back in place of the fakes of a text',
						action: 'Unmask a text',
					},
				],
				default: 'mask',
			},
			{
				displayName: 'Text Field',
				name: 'field',
				type: 'string',
				default: 'text',
				required: true,
				description: 'The field of each item that holds the text',
				displayOptions: { show: { operation: ['mask', 'scan', 'unmask'] } },
			},
			{
				displayName: 'Masked Text',
				name: 'maskedText',
				type: 'string',
				default: '',
				placeholder: "e.g. {{ $('Latet Mask').item.json.text }}",
				description:
					'The masked text the model was given for each item, as an expression that reads it from the node that masked it',
				hint: "With it, Latet also restores the fakes the model rewrote, and does not flag the words that text holds in clear. Left empty, more items go to Needs Review. Take it from the same item (.item): with another item's masked text, an answer that names the customer by the first name alone gets another customer's real first name back. So the node refuses reading another node's items by their place (.first(), .last(), .all(...), .itemMatching(...) of another index, $node[...]), or with $items(...), and points to .item or .itemMatching($itemIndex); it sends to Needs Review, with no masked text, the items of different texts that have the same masked text, unless One Masked Text for All Items is on.",
				displayOptions: { show: { operation: ['unmask'], ...SINCE_VERSION_2 } },
			},
			{
				displayName: 'Value Field',
				name: 'valueField',
				type: 'string',
				default: 'value',
				required: true,
				description:
					'The field of each item that holds a value to forget, written exactly as the vault keeps it',
				displayOptions: { show: { operation: ['forget'] } },
			},
			{
				displayName: 'Kind',
				name: 'kind',
				type: 'options',
				options: [
					{
						name: 'Data',
						value: 'data',
						description: "Logs, records, a program's output",
					},
					{
						name: 'Prose',
						value: 'prose',
						description: 'Text people wrote: messages, documents',
					},
				],
				default: 'prose',
				description: 'What the texts are, which tells Latet how to read them',
				displayOptions: { show: { operation: ['mask', 'scan'] } },
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'A Name Used Alone',
						name: 'nameUsedAlone',
						type: 'options',
						noDataExpression: true,
						options: [
							{
								name: 'Restore',
								value: 'restore',
								description:
									'The item goes on: Latet restores a part alone only for the persons its Masked Text names, as a reply that says Dear Luca to Luca Rossi',
							},
							{
								name: 'Send to Needs Review',
								value: 'review',
								description:
									'The item is one where a fake may be left, which If a Fake May Be Left sends to Needs Review (or marks, or stops on)',
							},
						],
						default: 'restore',
						description:
							"What to do with an item whose text got a part of a person's name back alone, a first name or a surname, as its restoredParts field counts",
						displayOptions: { show: { '/operation': ['unmask'], ...SINCE_VERSION_2 } },
					},
					{
						displayName: 'Batch Size',
						name: 'batchSize',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 1000 },
						default: 1000,
						description: BATCH_SIZE,
						displayOptions: { show: { '/operation': ['forget', 'mask', 'scan'] } },
					},
					{
						displayName: 'Batch Size',
						name: 'batchSize',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 1000 },
						default: 1000,
						description: BATCH_SIZE,
						displayOptions: { show: { '/operation': ['unmask'], ...BEFORE_VERSION_2 } },
					},
					{
						// an Unmask of version 2 sends 100 items a call when it is not set (CHECKED_TEXTS), and shows that
						displayName: 'Batch Size',
						name: 'batchSize',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 1000 },
						default: 100,
						description:
							'How many items go to the server in one call (1,000 at most). Latet checks the items of one call within one budget, a text and its Masked Text counted together, and those past it go to Needs Review as not checked: with Latet 0.18.0, 1,000 ordinary replies with their prompts are checked whole; longer or more varied ones, fewer.',
						displayOptions: { show: { '/operation': ['unmask'], ...SINCE_VERSION_2 } },
					},
					{
						displayName: 'If a Fake May Be Left',
						name: 'ifFakeMayBeLeft',
						type: 'options',
						noDataExpression: true,
						options: [
							{
								name: 'Mark the Item',
								value: 'mark',
								description:
									'One output: the item goes on, its unrestored and shownMismatch fields saying what may be left',
							},
							{
								name: 'Send to Needs Review',
								value: 'review',
								description: 'The item goes to the Needs Review output instead of Restored',
							},
							{
								name: 'Stop the Workflow',
								value: 'stop',
								description: 'An error naming the item stops the workflow',
							},
						],
						default: 'review',
						description:
							'What to do with an item whose restored text may still hold a fake, or whose Masked Text does not match it',
						displayOptions: { show: { '/operation': ['unmask'], ...SINCE_VERSION_2 } },
					},
					{
						displayName: 'One Masked Text for All Items',
						name: 'oneMaskedTextForAllItems',
						type: 'boolean',
						noDataExpression: true,
						default: false,
						description:
							'Whether every item was given the same masked text (a shared prompt read with .first(), an answer split into items): the node then takes a Masked Text that reads another item, and does not send to Needs Review the items of different texts that share one',
						displayOptions: { show: { '/operation': ['unmask'], ...SINCE_VERSION_2 } },
					},
					{
						displayName: 'Output Field',
						name: 'outputField',
						type: 'string',
						default: '',
						description:
							'The field the masked or restored text goes to; left empty, it replaces the text in its own field',
						displayOptions: { show: { '/operation': ['mask', 'unmask'] } },
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const version = this.getNode().typeVersion;

		// The node lets no error out under Continue On Fail, in any operation or version: n8n would then pass the items
		// it received on its first output, a Mask's texts in clear toward the model, an Unmask's answers unchecked. A read
		// that fails is an error of fixed words, never n8n's own: under Continue On Fail, every item gets it for a setting
		// of the run (read at the first item, or a Masked Text that reads another item), on Needs Review when there is
		// one, and its item alone for a parameter of an item.
		const everyItemFails = (
			words: string,
			description: string,
			review: boolean,
		): INodeExecutionData[][] => {
			const failure = new NodeOperationError(this.getNode(), words, { description });
			if (!this.continueOnFail()) throw failure;
			const failed = items.map((_, item) => ({ json: { error: words }, pairedItem: { item } }));
			return review ? [[], failed] : [failed];
		};
		let operation: Operation;
		try {
			operation = this.getNodeParameter('operation', 0) as Operation;
		} catch {
			// the editor gives it no expression, a workflow's JSON may: with no operation, one output
			return everyItemFails(NO_OPERATION, UNREADABLE_HINT, false);
		}
		// An Unmask of version 2 reads what may be left in each text, and sends the items that may hold a fake to Needs
		// Review (as its outputs say), stops on them, or marks them. Version 1 reads nothing of it.
		const checked = version >= 2 && operation === 'unmask';
		// read as the outputs expression reads it, unresolved (it takes no expression), so that no read can fail it
		const onLeftover = checked
			? this.getNodeParameter('options.ifFakeMayBeLeft', 0, 'review', { rawExpressions: true })
			: undefined;
		const toReview = outputsOf(version, operation, onLeftover).length === 2;
		const stop = onLeftover === 'stop';
		let options: IDataObject;
		try {
			options = this.getNodeParameter('options', 0, {}) as IDataObject;
		} catch {
			return everyItemFails(NO_OPTIONS, UNREADABLE_HINT, toReview);
		}
		// Masked Text as the node holds it, unresolved: left empty, a checked Unmask sends no shown.
		const maskedText = checked
			? this.getNodeParameter('maskedText', 0, '', { rawExpressions: true })
			: '';
		// Unless every item was given one masked text, a Masked Text must be the item's own: another item's, an answer
		// that names its customer by a part of the name alone gets another customer's value back.
		const oneForAll = options.oneMaskedTextForAllItems === true;
		if (checked && !oneForAll && readsAnotherItem(maskedText)) {
			return everyItemFails(OTHER_ITEM, OTHER_ITEM_HINT, toReview);
		}
		// A Name Used Alone: review makes a part of a name restored alone one more thing that may be left.
		const partsToReview = checked && options.nameUsedAlone === 'review';
		let url: string;
		try {
			const credentials = await this.getCredentials('latetApi');
			url = appsUrl(String(credentials.url ?? ''), operation);
		} catch {
			return everyItemFails(NO_CREDENTIALS, CREDENTIALS_HINT, toReview);
		}
		// A parameter of an item, or an error of fixed words that names the item and the parameter's label in the editor.
		const parameter = (name: string, itemIndex: number, fallback: unknown, label: string) => {
			try {
				return this.getNodeParameter(name, itemIndex, fallback);
			} catch {
				throw new NodeOperationError(
					this.getNode(),
					`Item ${itemIndex}: its ${label} could not be read`,
					{ itemIndex, description: UNREADABLE_HINT },
				);
			}
		};
		// Masked Text, left empty, sends no shown. Filled, it is sent for every item, "" for an item it gives no text
		// (undefined, null, anything but a string), so that a broken expression shows as shownMismatch instead of leaving
		// the checks out.
		const sendsShown = checked && maskedText !== '';

		const answered: Array<INodeExecutionData | undefined> = new Array(items.length);
		const clean = new Set<number>(); // with Needs Review: the items that go to Restored
		const pending: Pending[] = [];
		// The text of an item, on its way to the server, or an error of the node's own words.
		const pend = (itemIndex: number) => {
			const [name, label] =
				operation === 'forget' ? ['valueField', 'Value Field'] : ['field', 'Text Field'];
			const field = parameter(name, itemIndex, undefined, label) as string;
			const text = items[itemIndex].json[field];
			if (typeof text !== 'string') {
				// the field's name as typed; one that an expression gave is not quoted, as it may be the item's text itself
				// (an expression that reads the text, as dragging the field from the input writes it)
				const typed =
					this.getNodeParameter(name, itemIndex, '', { rawExpressions: true }) === field;
				throw new NodeOperationError(
					this.getNode(),
					typed
						? `Item ${itemIndex} has no text in the field "${field}"`
						: `Item ${itemIndex} has no text in the field its ${label} expression names`,
					{
						itemIndex,
						description: 'The field is missing, or holds something else than a string.',
					},
				);
			}
			const kind =
				operation === 'mask' || operation === 'scan'
					? (parameter('kind', itemIndex, 'prose', 'Kind') as Kind)
					: 'prose';
			const itemOptions = parameter('options', itemIndex, {}, 'Options') as IDataObject;
			const output = (itemOptions.outputField as string | undefined) || field;
			// Version 2: a field named as one the result writes would lose the text to it (version 1 as it was).
			const reserved = version >= 2 ? resultFields(operation, checked) : [];
			for (const [named, which] of [
				[field, label],
				[output, 'Output Field'],
			] as const) {
				if (!reserved.includes(named)) continue;
				throw new NodeOperationError(
					this.getNode(),
					`The ${which} names a field the ${operation} writes its result to, which would overwrite the text: choose another name than ${reserved.join(', ')}`,
					{ itemIndex, description: `The result's fields: ${reserved.join(', ')}.` },
				);
			}
			const shown = sendsShown ? parameter('maskedText', itemIndex, '', 'Masked Text') : '';
			pending.push({
				index: itemIndex,
				text,
				kind,
				output,
				shown: typeof shown === 'string' ? shown : '',
				shared: false,
			});
		};
		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				pend(itemIndex);
			} catch (error) {
				// pend's error is the node's own NodeOperationError, which this gives back as it is; under Continue On Fail
				// the item gets it alone (with Needs Review, there), and the others are sent
				const failure = new NodeOperationError(this.getNode(), error, { itemIndex });
				if (!this.continueOnFail()) throw failure;
				answered[itemIndex] = { json: { error: failure.message }, pairedItem: { item: itemIndex } };
			}
		}
		// Items of different texts with one Masked Text, over the whole run (one execution, not one call): every item was
		// given another item's masked text, or the same one. Each goes with no masked text and as one where a fake may be
		// left.
		if (sendsShown && !oneForAll) {
			for (const n of sharedShown(pending)) pending[n].shared = true;
		}

		const forgotten = { forgotten: 0, unknown: 0 };
		const forgetPaired: IPairedItemData[] = [];
		// a checked Unmask in calls of CHECKED_TEXTS unless Batch Size says otherwise: the texts of a call past what Latet
		// checks in it are answered not checked, and go to Needs Review
		const size = batchSize(options.batchSize, checked ? CHECKED_TEXTS : MOST_TEXTS);
		for (const batch of inBatches(pending, size, (p) => p.kind)) {
			const first = batch[0].index;
			let failure: NodeApiError | undefined;
			let body: unknown;
			try {
				const response = (await this.helpers.httpRequestWithAuthentication.call(this, 'latetApi', {
					method: 'POST',
					url,
					body: requestBody(
						operation,
						batch.map((p) => p.text),
						batch[0].kind,
						// a shared item's text goes with no masked text (null): with the shared one in scope, a first name
						// or a number of another item's fake would come back in it as that customer's value
						sendsShown ? batch.map((p) => (p.shared ? null : p.shown)) : undefined,
						checked, // version 2 asks Latet for the checks in every Unmask; version 1 never
					),
					json: true,
					returnFullResponse: true,
					ignoreHttpStatusErrors: true,
				})) as IN8nHttpFullResponse;
				body = response.body;
				if (response.statusCode !== 200) {
					failure = new NodeApiError(
						this.getNode(),
						{ error: refusal(response.statusCode, body) },
						{
							message: `Latet refused the call: ${refusal(response.statusCode, body)}`,
							description: hint(response.statusCode, response.headers?.['retry-after']),
							httpCode: String(response.statusCode),
							itemIndex: first,
						},
					);
				}
			} catch (error) {
				// Its words alone, never the error itself: n8n's error of a request holds the request, and its token.
				const why = error instanceof Error ? error.message : String(error);
				failure = new NodeApiError(this.getNode(), { error: why } as JsonObject, {
					message: 'The call to the Latet server did not go through',
					description: why,
					itemIndex: first,
				});
			}

			const written = failure ? undefined : writtenOf(operation, body, batch, checked);
			if (!failure && written === undefined) {
				// a server before Latet 0.18.0 does not say what may be left: version 2 never passes its texts as checked
				const older = checked && unguarded(body);
				failure = new NodeApiError(
					this.getNode(),
					{ error: older ? UNGUARDED : NOT_THE_API },
					older
						? { message: UNGUARDED, description: UNGUARDED_HINT, itemIndex: first }
						: { message: NOT_THE_API, itemIndex: first },
				);
			}
			if (failure) {
				if (!this.continueOnFail()) throw failure;
				for (const p of batch) {
					answered[p.index] = { json: { error: failure.message }, pairedItem: { item: p.index } };
				}
				continue;
			}

			if (operation === 'forget') {
				const found = written as { forgotten: number; unknown: number };
				forgotten.forgotten += found.forgotten;
				forgotten.unknown += found.unknown;
				forgetPaired.push(...batch.map((p) => ({ item: p.index })));
				continue;
			}
			for (const [n, fields] of (written as IDataObject[]).entries()) {
				const index = batch[n].index;
				const flagged = checked && mayHoldFake(fields, partsToReview);
				if (flagged && stop) {
					// the item's index and what may be left, in reason codes and counts: never a text
					const error = new NodeOperationError(
						this.getNode(),
						`Item ${index}: a fake may be left in its restored text`,
						{ itemIndex: index, description: leftoverSummary(fields, partsToReview) },
					);
					if (!this.continueOnFail()) throw error;
					answered[index] = { json: { error: error.message }, pairedItem: { item: index } };
					continue;
				}
				if (!flagged) clean.add(index);
				const item: INodeExecutionData = {
					json: { ...items[index].json, ...fields },
					pairedItem: { item: index },
				};
				if (items[index].binary) item.binary = items[index].binary;
				answered[index] = item;
			}
		}

		const out = answered.filter((item): item is INodeExecutionData => item !== undefined);
		if (operation === 'forget' && forgetPaired.length > 0) {
			out.push({ json: { ...forgotten }, pairedItem: forgetPaired });
		}
		if (!toReview) return [out];
		// Restored has the items restored with nothing left; Needs Review the others, an item that failed (Continue On
		// Fail) included, as nothing checked its text
		const restored: INodeExecutionData[] = [];
		const review: INodeExecutionData[] = [];
		answered.forEach((item, index) => {
			if (item) (clean.has(index) ? restored : review).push(item);
		});
		return [restored, review];
	}
}
