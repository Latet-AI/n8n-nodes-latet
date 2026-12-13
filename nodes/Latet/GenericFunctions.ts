import type { IDataObject, INodeOutputConfiguration, NodeConnectionType } from 'n8n-workflow';

// The applications API of a Latet server: its path, and how many texts (or values to forget) one call takes at most.
export const APPS_API = '/_latet/apps/v1';
export const MOST_TEXTS = 1000;
// The items of a checked Unmask (node version 2) in one call when Batch Size is not set: Latet reads the fakes a call's
// texts may hold within one budget for the whole call, each text with its Masked Text, the two counted together, and
// answers the texts past it as not checked. A call of 1,000 ordinary replies (115 words, an amount, a date, a
// reference and an IBAN each), each with its Masked Text (instructions, the same for every item or each item's own,
// then a customer's message as long as the reply), is checked whole (Latet 0.18.0, its test
// tests/server/test_apps_unmask_batch.py); longer or more varied texts and prompts give fewer, so 100 leaves room.
export const CHECKED_TEXTS = 100;
const MOST_WORDS = 500; // characters kept of the server's words in an error

export type Operation = 'forget' | 'mask' | 'scan' | 'unmask';
export type Kind = 'data' | 'prose';

/** The address of an operation on the server whose address the credentials give, with or without a final slash. */
export function appsUrl(server: string, operation: Operation): string {
	return `${server.trim().replace(/\/+$/, '')}${APPS_API}/${operation}`;
}

/**
 * The body of a call: the texts and their kind for scan and mask, the texts alone for unmask, values for forget. An
 * unmask also sends `shown`, the masked text each model was given, when the node has a Masked Text (a list, never `null`
 * in its place, which the server refuses; a `null` entry, for a text whose Masked Text another item with another text
 * has too, sends that text with no masked text, restored from the whole vault and checked, nothing of another item in
 * scope), and `check: true` when it is checked (node version 2): Latet 0.18.0 checks an unmask only when it asks
 * (shown or check), or when its key checks every unmask, and answers what may be left only then.
 */
export function requestBody(
	operation: Operation,
	texts: string[],
	kind: Kind,
	shown?: Array<string | null>,
	check = false,
): IDataObject {
	if (operation === 'forget') return { values: texts };
	if (operation === 'unmask') {
		const body: IDataObject = shown === undefined ? { texts } : { texts, shown };
		if (check) body.check = true;
		return body;
	}
	return { texts, kind };
}

/**
 * The outputs of the node. n8n works them out from the description through an expression, into which this function is
 * written as its source, so it uses nothing but its arguments: an Unmask of version 2 sends what may hold a fake to an
 * output of its own, Needs Review, unless If a Fake May Be Left says to mark the item or to stop; one output otherwise,
 * as version 1 has.
 */
export function outputsOf(
	version: unknown,
	operation: unknown,
	onLeftover: unknown,
): Array<NodeConnectionType | INodeOutputConfiguration> {
	if (
		typeof version === 'number' &&
		version >= 2 &&
		operation === 'unmask' &&
		onLeftover !== 'mark' &&
		onLeftover !== 'stop'
	) {
		return [
			{ type: 'main', displayName: 'Restored' },
			{ type: 'main', displayName: 'Needs Review' },
		];
	}
	return ['main'];
}

/** `entries` in runs of at most `size` consecutive entries of the same key (one call each: a call has one kind). */
export function inBatches<T>(entries: T[], size: number, key: (entry: T) => string): T[][] {
	const batches: T[][] = [];
	let batch: T[] = [];
	for (const entry of entries) {
		if (batch.length > 0 && (batch.length >= size || key(batch[0]) !== key(entry))) {
			batches.push(batch);
			batch = [];
		}
		batch.push(entry);
	}
	if (batch.length > 0) batches.push(batch);
	return batches;
}

/** The batch size the options ask for, between 1 and the most a call takes; `unset` when they ask for none. */
export function batchSize(asked: unknown, unset: number = MOST_TEXTS): number {
	const size = typeof asked === 'number' && Number.isFinite(asked) ? Math.floor(asked) : unset;
	return Math.min(Math.max(size, 1), MOST_TEXTS);
}

function isObject(value: unknown): value is IDataObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

// The places of the values found or replaced (`type`, `class`, `start`, `end`), or undefined when it is not a list of them;
// with `withReason`, the places where a fake may be left, each with its `reason` too. No other field is kept.
function places(value: unknown, withReason = false): IDataObject[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const found: IDataObject[] = [];
	for (const place of value) {
		if (!isObject(place)) return undefined;
		const { type, start, end, reason } = place;
		const eclass = place.class;
		if (
			typeof type !== 'string' ||
			typeof eclass !== 'string' ||
			!isCount(start) ||
			!isCount(end) ||
			(withReason && typeof reason !== 'string')
		) {
			return undefined;
		}
		found.push(
			withReason
				? { type, class: eclass, start, end, reason }
				: { type, class: eclass, start, end },
		);
	}
	return found;
}

function counts(value: unknown): IDataObject | undefined {
	if (!isObject(value)) return undefined;
	return Object.values(value).every(isCount) ? value : undefined;
}

/** The `count` results of an answer, or undefined when it is not the applications API's. */
export function resultsOf(body: unknown, count: number): IDataObject[] | undefined {
	if (!isObject(body) || !Array.isArray(body.results) || body.results.length !== count)
		return undefined;
	return body.results.every(isObject) ? (body.results as IDataObject[]) : undefined;
}

/** What a scan's result writes to its item: where the values are in its text, and how many of each type. */
export function scanFields(result: IDataObject): IDataObject | undefined {
	const findings = places(result.findings);
	const found = counts(result.counts);
	return findings && found ? { findings, counts: found } : undefined;
}

/**
 * What a mask's result writes to its item: the masked text in `field`, where its fakes are and how many of each type;
 * for a text Latet did not answer, `blocked` and no text (null in `field`, so that the text in clear goes no further).
 */
export function maskFields(result: IDataObject, field: string): IDataObject | undefined {
	if ('blocked' in result) {
		return typeof result.blocked === 'string'
			? { [field]: null, blocked: result.blocked }
			: undefined;
	}
	const replacements = places(result.replacements);
	const replaced = counts(result.counts);
	if (typeof result.text !== 'string' || !replacements || !replaced) return undefined;
	return { [field]: result.text, replacements, counts: replaced };
}

/**
 * The fields an operation writes its result to besides its text (`scanFields`, `maskFields`, `unmaskFields`; a checked
 * Unmask's `sharedMaskedText` too): a Text Field or an Output Field of one of these names would have the text
 * overwritten by them. Refused in node version 2 (`resultFieldOf`); version 1 overwrites them, as its README says.
 */
export function resultFields(operation: string, checked: boolean): string[] {
	if (operation === 'scan') return ['findings', 'counts'];
	if (operation === 'mask') return ['replacements', 'counts', 'blocked', 'degraded'];
	if (operation === 'unmask') {
		return checked
			? ['restored', 'restoredParts', 'unrestored', 'shownMismatch', 'sharedMaskedText']
			: ['restored'];
	}
	return [];
}

/**
 * What an unmask's result writes to its item: the restored text in `field`, and how many values it restored. Version 2
 * (`checked`) also writes how many times a part of a person's name came back alone (`restoredParts`, null when the
 * server did not count them), where a fake may be left in the text (`unrestored`, the server's places, each with its
 * reason) and whether the text holds a fake that its masked text does not (`shownMismatch`); a result without
 * `unrestored` is then not one it can read.
 */
export function unmaskFields(
	result: IDataObject,
	field: string,
	checked = false,
): IDataObject | undefined {
	if (typeof result.text !== 'string' || !isCount(result.restored)) return undefined;
	if (!checked) return { [field]: result.text, restored: result.restored };
	const unrestored = places(result.unrestored, true);
	const shownMismatch = result.shown_mismatch === undefined ? false : result.shown_mismatch;
	if (!unrestored || typeof shownMismatch !== 'boolean') return undefined;
	// absent: a server that does not count them (null); there, a count
	if (result.restored_parts !== undefined && !isCount(result.restored_parts)) return undefined;
	return {
		[field]: result.text,
		restored: result.restored,
		restoredParts: result.restored_parts ?? null,
		unrestored,
		shownMismatch,
	};
}

// A Masked Text expression that reads another item than the one unmasked. Another node's items read by their place
// (`$('Latet Mask')`, `$node["Latet Mask"]`): `.first()`, `.last()`, every `.all(` (`.all()[$itemIndex]` is the Mask
// node's item at this node's index, which a Filter, an If or a failed item between them moves), `.itemMatching(` of
// another index, and `$node[...]`'s or `$node.Name`'s `.json`, `.binary` and `.data` (read as `.json` is); a method
// read as `['first']` too, and called with `?.()`. This node's own input
// (`$input`): `.first()`, `.last()`, `.itemMatching(` of another index and `.all()` but `.all()[$itemIndex]`, the item
// itself. And `$items(`. A node's name is read whole, quoted, a `)` or a `]` in it included. Spaces and `?.` allowed
// where JavaScript allows them. Not refused: `.item`, `.itemMatching($itemIndex)` (paired), and n8n's own `.first()`
// and `.last()` of a list or a text of the item (`.item.json.parts.first()`). A pattern only: the sharing rule
// (sharedShown) catches whatever else gives items one Masked Text.
const QUOTED = String.raw`(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\x60(?:\\.|[^\x60\\])*\x60)`;
const NODE_CALL = String.raw`\$\(\s*(?:${QUOTED}|[^)'"\x60]*)\s*\)`;
const NODE_INDEX = String.raw`\$node(?:\s*\[\s*(?:${QUOTED}|[^\]'"\x60]*)\s*\]|\s*\??\.\s*[A-Za-z_$][\w$]*)`;
// A call's opening, `?.` allowed before it (`.all?.()`).
const CALL = String.raw`\s*(?:\?\.\s*)?\(`;
const OWN = String.raw`\s*\$itemIndex\s*`;
/** A member `name` read after a receiver: `.name`, `?.name` or `['name']`. */
const member = (name: string): string =>
	String.raw`(?:\s*\??\.\s*(?:${name})\b|\s*(?:\?\.)?\s*\[\s*(?:'(?:${name})'|"(?:${name})"|\x60(?:${name})\x60)\s*\])`;
const OTHER_ITEM = [
	new RegExp(String.raw`${NODE_CALL}${member('first|last|all')}${CALL}`),
	new RegExp(String.raw`${NODE_CALL}${member('itemMatching')}${CALL}(?!${OWN}\))`),
	new RegExp(String.raw`${NODE_INDEX}${member('first|last|all|itemMatching|json|binary|data')}`),
	new RegExp(String.raw`\$input${member('first|last')}${CALL}`),
	new RegExp(String.raw`\$input${member('itemMatching')}${CALL}(?!${OWN}\))`),
	new RegExp(String.raw`\$input${member('all')}${CALL}\s*\)(?!\s*(?:\?\.)?\s*\[${OWN}\])`),
	/\$items\s*\(/,
];

/** Whether a Masked Text, as the node holds it (unresolved), is an expression that reads another item. */
export function readsAnotherItem(raw: unknown): boolean {
	return (
		typeof raw === 'string' &&
		raw.startsWith('=') &&
		OTHER_ITEM.some((pattern) => pattern.test(raw))
	);
}

/**
 * The positions of the entries whose Masked Text (`shown`, not empty) another entry of the run has too with another
 * text: an expression that reads another item, or the same text for every item, gives every item one Masked Text, and
 * Latet would restore one customer's name, by a part alone, in another customer's answer.
 */
export function sharedShown(entries: Array<{ text: string; shown: string }>): Set<number> {
	const byShown = new Map<string, number[]>();
	entries.forEach((entry, n) => {
		if (entry.shown === '') return;
		const positions = byShown.get(entry.shown);
		if (positions) positions.push(n);
		else byShown.set(entry.shown, [n]);
	});
	const shared = new Set<number>();
	for (const positions of byShown.values()) {
		const first = entries[positions[0]].text;
		if (positions.some((n) => entries[n].text !== first)) {
			for (const n of positions) shared.add(n);
		}
	}
	return shared;
}

/** Whether every result of an unmask's answer lacks `unrestored`: the answer of a server before Latet 0.18.0. */
export function unguarded(body: unknown): boolean {
	return (
		isObject(body) &&
		Array.isArray(body.results) &&
		body.results.length > 0 &&
		body.results.every((result) => isObject(result) && result.unrestored === undefined)
	);
}

/**
 * Whether the fields of an unmask of version 2 say that a fake may be left in its text, or that its Masked Text is
 * another item's too; with `parts` (A Name Used Alone: review), also a part of a name restored alone, or parts the
 * server did not count.
 */
export function mayHoldFake(fields: IDataObject, parts = false): boolean {
	return (
		(Array.isArray(fields.unrestored) && fields.unrestored.length > 0) ||
		fields.shownMismatch === true ||
		fields.sharedMaskedText === true ||
		(parts && fields.restoredParts !== 0)
	);
}

/**
 * What the fields of an unmask of version 2 say may be left, in counts and reason codes alone (never a text, a value or
 * a fake), for an error; with `parts`, the parts of names restored alone too.
 */
export function leftoverSummary(fields: IDataObject, parts = false): string {
	const unrestored = Array.isArray(fields.unrestored) ? (fields.unrestored as IDataObject[]) : [];
	const reasons = new Map<string, number>();
	for (const place of unrestored) {
		const reason = String(place.reason);
		reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
	}
	const said: string[] = [];
	if (unrestored.length > 0) {
		const counted = Array.from(reasons, ([reason, n]) => `${n} ${reason}`).join(', ');
		const noun = unrestored.length === 1 ? 'place' : 'places';
		said.push(`${unrestored.length} ${noun} where a fake may be left (${counted})`);
	}
	if (fields.shownMismatch === true)
		said.push('the text holds a fake that its Masked Text does not');
	if (fields.sharedMaskedText === true)
		said.push('its Masked Text is also that of an item with another text');
	if (parts && fields.restoredParts !== 0) {
		const n = fields.restoredParts;
		said.push(
			isCount(n)
				? `${n} ${n === 1 ? 'part of a name' : 'parts of names'} restored alone`
				: 'the server did not count the parts of names restored alone',
		);
	}
	return said.join('; ');
}

/** What a mask call says ran weaker on it (`degraded`): a list, empty when it said nothing; undefined when malformed. */
export function degradedOf(body: unknown): string[] | undefined {
	if (!isObject(body)) return undefined;
	const degraded = body.degraded ?? [];
	if (!Array.isArray(degraded) || !degraded.every((name) => typeof name === 'string'))
		return undefined;
	return degraded as string[];
}

/** How many values a forget call forgot and how many the vault did not know, or undefined when malformed. */
export function forgetCounts(body: unknown): { forgotten: number; unknown: number } | undefined {
	if (!isObject(body) || !isCount(body.forgotten) || !isCount(body.unknown)) return undefined;
	return { forgotten: body.forgotten, unknown: body.unknown };
}

/** The server's words for a refusal (`error`), printable and short; `HTTP <status>` when it gave none. */
export function refusal(statusCode: number, body: unknown): string {
	const said = isObject(body) ? body.error : undefined;
	const words = typeof said === 'string' && said.trim() ? said : `HTTP ${statusCode}`;
	return Array.from(words)
		.filter((char) => char >= ' ' && char !== '\u007f')
		.join('')
		.slice(0, MOST_WORDS);
}

/** What to do about a refusal, by its status. */
export function hint(statusCode: number, retryAfter: unknown): string | undefined {
	const wait =
		typeof retryAfter === 'string' && /^\d+$/.test(retryAfter.trim())
			? retryAfter.trim()
			: undefined;
	switch (statusCode) {
		case 401:
			return 'The server does not know the token (revoked, rotated or mistyped): check the Latet API credentials.';
		case 403:
			return 'Use a token with the permission of this operation: an administrator makes one with latet server keys add-token.';
		case 413:
		case 422:
			return 'Send fewer texts in a call: lower Batch Size in the options.';
		case 429:
		case 503:
			return `Wait${wait ? ` ${wait} s, as the server asked,` : ''} then try again: the node's Retry On Fail setting does it for you.`;
		case 507:
			return "The API key's vault is full: an administrator raises its limit with latet server keys limit.";
		default:
			return undefined;
	}
}
