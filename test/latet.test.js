// The Latet node and its credentials, as n8n runs them, against a stand-in for n8n's execute context whose
// httpRequestWithAuthentication records each call and answers as a Latet server would. Runs on the build (dist).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { NodeHelpers, Workflow } = require('n8n-workflow');

const { Latet } = require('../dist/nodes/Latet/Latet.node.js');
const { LatetApi } = require('../dist/credentials/LatetApi.credentials.js');

const SERVER = 'https://latet.example.com';
const TOKEN = 'latet_key_' + 'a'.repeat(43);

// A run of the node: the items it is given, its parameters, and how the server answers each call (`answer(body)` gives
// `{statusCode, body, headers}`, or throws as a connection that failed). A parameter is a value, or a function of the
// item's index for an expression (one that throws is an expression n8n cannot resolve); `raw` gives an expression as
// the node holds it, unresolved, which n8n reads without resolving it. A name may be a path (`options.batchSize`), as
// n8n's are. Credentials that are an Error are ones n8n cannot read. Gives the first output, every output, and the
// calls made.
async function run({
	items,
	params,
	raw = {},
	answer,
	version = 1,
	credentials = { url: SERVER, token: TOKEN },
	continueOnFail = false,
}) {
	const calls = [];
	const context = {
		getInputData: () => items,
		getNodeParameter: (name, index, fallback, options) => {
			const [root, ...path] = name.split('.');
			let value = params[root];
			if (options && options.rawExpressions) {
				if (name in raw) return raw[name];
				if (typeof value === 'function') return fallback; // an expression with no text given in raw
			} else if (typeof value === 'function') {
				value = value(index);
			}
			for (const key of path)
				value = value === undefined || value === null ? undefined : value[key];
			return value === undefined ? fallback : value;
		},
		getCredentials: async (name) => {
			assert.equal(name, 'latetApi');
			if (credentials instanceof Error) throw credentials;
			return credentials;
		},
		getNode: () => ({
			id: 'latet',
			name: 'Latet',
			type: '@latet-ai/n8n-nodes-latet.latet',
			typeVersion: version,
			position: [0, 0],
			parameters: {},
		}),
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: async function (type, options) {
				calls.push({ type, options });
				return answer(options.body, options);
			},
		},
	};
	const outputs = await new Latet().execute.call(context);
	return { output: outputs[0], outputs, calls };
}

// The node as n8n's own code sees it in a workflow: its parameters once n8n has filled in the defaults of those it
// shows (and left out those it hides), and the outputs n8n works out from its description.
function inWorkflow(version, parameters) {
	const latet = new Latet();
	const nodeTypes = {
		getByName: () => latet,
		getByNameAndVersion: () => latet,
		getKnownTypes: () => ({}),
	};
	const workflow = new Workflow({
		nodes: [
			{
				id: 'latet',
				name: 'Latet',
				type: '@latet-ai/n8n-nodes-latet.latet',
				typeVersion: version,
				position: [0, 0],
				parameters,
			},
		],
		connections: {},
		active: false,
		nodeTypes,
	});
	const node = workflow.getNode('Latet');
	const outputs = NodeHelpers.getNodeOutputs(workflow, node, latet.description).map((output) =>
		typeof output === 'string' ? output : (output.displayName ?? output.type),
	);
	return { parameters: node.parameters, outputs };
}

function texts(n, field = 'text') {
	return Array.from({ length: n }, (_, i) => ({ json: { id: i, [field]: `text ${i}` } }));
}

const ok = (body) => ({ statusCode: 200, headers: {}, body });

describe('the credentials', () => {
	const credentials = new LatetApi();

	it('are the server address and a token kept as a password', () => {
		assert.equal(credentials.name, 'latetApi');
		const url = credentials.properties.find((p) => p.name === 'url');
		const token = credentials.properties.find((p) => p.name === 'token');
		assert.equal(url.type, 'string');
		assert.equal(token.type, 'string');
		assert.equal(token.typeOptions.password, true);
	});

	it('send the token as a bearer token', () => {
		const header = credentials.authenticate.properties.headers.Authorization;
		// n8n resolves the expression with the credentials' values
		const resolved = header.replace(/^=/, '').replace('{{$credentials.token}}', TOKEN);
		assert.equal(resolved, `Bearer ${TOKEN}`);
		assert.equal(credentials.authenticate.type, 'generic');
	});

	it('are tested with a scan of one text', () => {
		const { request } = credentials.test;
		assert.equal(request.method, 'POST');
		assert.equal(request.baseURL, '={{$credentials.url}}');
		assert.equal(request.url, '/_latet/apps/v1/scan');
		assert.deepEqual(request.body, { texts: ['latet'] });
	});
});

describe('the calls', () => {
	it('scan sends the texts and their kind to the scan route with the credentials', async () => {
		const { calls } = await run({
			items: texts(2),
			params: { operation: 'scan', field: 'text', kind: 'data' },
			answer: (body) => ok({ results: body.texts.map(() => ({ findings: [], counts: {} })) }),
		});
		assert.equal(calls.length, 1);
		assert.equal(calls[0].type, 'latetApi');
		assert.equal(calls[0].options.method, 'POST');
		assert.equal(calls[0].options.url, `${SERVER}/_latet/apps/v1/scan`);
		assert.deepEqual(calls[0].options.body, { texts: ['text 0', 'text 1'], kind: 'data' });
		assert.equal(calls[0].options.json, true);
	});

	it('mask sends prose by default; unmask sends no kind', async () => {
		const masked = await run({
			items: texts(1),
			params: { operation: 'mask', field: 'text' },
			answer: (body) =>
				ok({ results: body.texts.map((t) => ({ text: t, replacements: [], counts: {} })) }),
		});
		assert.equal(masked.calls[0].options.url, `${SERVER}/_latet/apps/v1/mask`);
		assert.deepEqual(masked.calls[0].options.body, { texts: ['text 0'], kind: 'prose' });
		const unmasked = await run({
			items: texts(1),
			params: { operation: 'unmask', field: 'text' },
			answer: (body) => ok({ results: body.texts.map((t) => ({ text: t, restored: 0 })) }),
		});
		assert.equal(unmasked.calls[0].options.url, `${SERVER}/_latet/apps/v1/unmask`);
		assert.deepEqual(unmasked.calls[0].options.body, { texts: ['text 0'] });
	});

	it('an Unmask of version 2 asks for the checks in every call; version 1 never', async () => {
		// Latet 0.18.0 checks an unmask only when it asks (shown or check: true), or when its key checks every unmask
		const checked = await run({
			items: texts(3),
			version: 2,
			params: { operation: 'unmask', field: 'text', maskedText: '', options: { batchSize: 2 } },
			answer: unmasked(),
		});
		assert.deepEqual(
			checked.calls.map((c) => c.options.body),
			[
				{ texts: ['text 0', 'text 1'], check: true },
				{ texts: ['text 2'], check: true },
			],
		);
		const old = await run({
			items: texts(1),
			params: { operation: 'unmask', field: 'text', maskedText: () => 'masked 0' },
			raw: { maskedText: MASK_EXPRESSION },
			answer: (body) => ok({ results: body.texts.map((t) => ({ text: t, restored: 0 })) }),
		});
		assert.deepEqual(old.calls[0].options.body, { texts: ['text 0'] });
		// scan, mask and forget of version 2 never send it
		for (const operation of ['scan', 'mask']) {
			const { calls } = await run({
				items: texts(1),
				version: 2,
				params: { operation, field: 'text' },
				answer: (body) =>
					ok({ results: body.texts.map((t) => ({ text: t, findings: [], replacements: [], counts: {} })) }),
			});
			assert.equal('check' in calls[0].options.body, false);
		}
	});

	it('forget sends the values of the field', async () => {
		const { calls } = await run({
			items: [
				{ json: { value: 'mario.rossi@acme.it' } },
				{ json: { value: 'IT60X0542811101000000123456' } },
			],
			params: { operation: 'forget', valueField: 'value' },
			answer: () => ok({ forgotten: 1, unknown: 1 }),
		});
		assert.equal(calls[0].options.url, `${SERVER}/_latet/apps/v1/forget`);
		assert.deepEqual(calls[0].options.body, {
			values: ['mario.rossi@acme.it', 'IT60X0542811101000000123456'],
		});
	});

	it("reads the server's address with or without a slash at its end", async () => {
		const { calls } = await run({
			items: texts(1),
			params: { operation: 'scan', field: 'text' },
			credentials: { url: `${SERVER}/latet/`, token: TOKEN },
			answer: () => ok({ results: [{ findings: [], counts: {} }] }),
		});
		assert.equal(calls[0].options.url, `${SERVER}/latet/_latet/apps/v1/scan`);
	});

	it('sends 2,500 items in 3 calls of 1,000, 1,000 and 500, each result back on its item', async () => {
		const { output, calls } = await run({
			items: texts(2500),
			params: { operation: 'unmask', field: 'text' },
			answer: (body) =>
				ok({ results: body.texts.map((t) => ({ text: t.toUpperCase(), restored: 1 })) }),
		});
		assert.deepEqual(
			calls.map((c) => c.options.body.texts.length),
			[1000, 1000, 500],
		);
		assert.equal(calls[1].options.body.texts[0], 'text 1000');
		assert.equal(output.length, 2500);
		assert.equal(output[1500].json.text, 'TEXT 1500');
		assert.equal(output[1500].json.id, 1500);
		assert.deepEqual(output[1500].pairedItem, { item: 1500 });
	});

	it('takes a smaller batch size, and never more than 1,000', async () => {
		const answer = (body) => ok({ results: body.texts.map(() => ({ findings: [], counts: {} })) });
		const small = await run({
			items: texts(250),
			params: { operation: 'scan', field: 'text', options: { batchSize: 100 } },
			answer,
		});
		assert.deepEqual(
			small.calls.map((c) => c.options.body.texts.length),
			[100, 100, 50],
		);
		const large = await run({
			items: texts(1500),
			params: { operation: 'scan', field: 'text', options: { batchSize: 5000 } },
			answer,
		});
		assert.deepEqual(
			large.calls.map((c) => c.options.body.texts.length),
			[1000, 500],
		);
	});

	it('a version 2 unmask sends calls of 100 when Batch Size is not set', async () => {
		// Latet checks the texts of a call within one budget, each with its Masked Text, those past it not checked: 1,000
		// ordinary replies with their prompts fit in it, so 100 leaves room for longer ones
		const { calls, outputs } = await run({
			items: texts(250),
			version: 2,
			params: { operation: 'unmask', field: 'text' },
			answer: unmasked(),
		});
		assert.deepEqual(
			calls.map((c) => c.options.body.texts.length),
			[100, 100, 50],
		);
		assert.equal(outputs[0].length, 250);
	});

	it('a version 2 unmask keeps a Batch Size that is set, never more than 1,000', async () => {
		const sizes = async (batchSize, n) =>
			(
				await run({
					items: texts(n),
					version: 2,
					params: { operation: 'unmask', field: 'text', options: { batchSize } },
					answer: unmasked(),
				})
			).calls.map((c) => c.options.body.texts.length);
		assert.deepEqual(await sizes(300, 700), [300, 300, 100]);
		assert.deepEqual(await sizes(5000, 1500), [1000, 500]);
	});

	it('a version 1 unmask and the other operations send calls of 1,000 when Batch Size is not set', async () => {
		const sizes = async (version, operation, answer) =>
			(
				await run({
					items: texts(1500),
					version,
					params: { operation, field: 'text' },
					answer,
				})
			).calls.map((c) => c.options.body.texts.length);
		const restored = (body) => ok({ results: body.texts.map((t) => ({ text: t, restored: 0 })) });
		const masked = (body) =>
			ok({ results: body.texts.map((t) => ({ text: t, replacements: [], counts: {} })) });
		assert.deepEqual(await sizes(1, 'unmask', restored), [1000, 500]);
		assert.deepEqual(await sizes(2, 'mask', masked), [1000, 500]);
		assert.deepEqual(await sizes(1, 'mask', masked), [1000, 500]);
	});

	it('sends texts of another kind in a call of their own', async () => {
		const { calls } = await run({
			items: texts(4),
			params: { operation: 'mask', field: 'text', kind: (i) => (i < 2 ? 'prose' : 'data') },
			answer: (body) =>
				ok({ results: body.texts.map((t) => ({ text: t, replacements: [], counts: {} })) }),
		});
		assert.deepEqual(
			calls.map((c) => [c.options.body.kind, c.options.body.texts.length]),
			[
				['prose', 2],
				['data', 2],
			],
		);
	});
});

describe('the answers', () => {
	it('scan writes findings and counts to the item, its text unchanged', async () => {
		const findings = [{ type: 'EMAIL', class: 'pii', start: 9, end: 28 }];
		const { output } = await run({
			items: [{ json: { id: 7, text: 'write to mario.rossi@acme.it' } }],
			params: { operation: 'scan', field: 'text' },
			answer: () => ok({ results: [{ findings, counts: { EMAIL: 1 } }] }),
		});
		assert.deepEqual(output[0].json, {
			id: 7,
			text: 'write to mario.rossi@acme.it',
			findings,
			counts: { EMAIL: 1 },
		});
		assert.deepEqual(output[0].pairedItem, { item: 0 });
	});

	it('mask puts the masked text in the field, with replacements, counts, blocked and degraded', async () => {
		const replacements = [{ type: 'EMAIL', class: 'pii', start: 9, end: 42 }];
		const blocked = 'the local reviewer stopped this text';
		const { output } = await run({
			items: [
				{ json: { id: 1, body: 'write to mario.rossi@acme.it' } },
				{ json: { id: 2, body: 'something the reviewer stops' } },
			],
			params: { operation: 'mask', field: 'body' },
			answer: () =>
				ok({
					results: [
						{
							text: 'write to tommaso.gallo@margie-6e5a.example',
							replacements,
							counts: { EMAIL: 1 },
						},
						{ blocked },
					],
					degraded: ['llm-review'],
				}),
		});
		assert.deepEqual(output[0].json, {
			id: 1,
			body: 'write to tommaso.gallo@margie-6e5a.example',
			replacements,
			counts: { EMAIL: 1 },
			degraded: ['llm-review'],
		});
		// a text Latet did not answer leaves the item without its text in clear
		assert.deepEqual(output[1].json, { id: 2, body: null, blocked, degraded: ['llm-review'] });
	});

	it('mask says nothing of degraded when the server did not', async () => {
		const { output } = await run({
			items: texts(1),
			params: { operation: 'mask', field: 'text' },
			answer: () => ok({ results: [{ text: 'text 0', replacements: [], counts: {} }] }),
		});
		assert.equal('degraded' in output[0].json, false);
	});

	it('unmask puts the restored text and how many values it restored', async () => {
		const { output } = await run({
			items: [{ json: { text: 'write to tommaso.gallo@margie-6e5a.example' } }],
			params: { operation: 'unmask', field: 'text' },
			answer: () => ok({ results: [{ text: 'write to mario.rossi@acme.it', restored: 1 }] }),
		});
		assert.deepEqual(output[0].json, { text: 'write to mario.rossi@acme.it', restored: 1 });
	});

	it('writes the text to another field when the options say so, the first left as it was', async () => {
		const { output } = await run({
			items: [{ json: { text: 'write to tommaso.gallo@margie-6e5a.example' } }],
			params: { operation: 'unmask', field: 'text', options: { outputField: 'restoredText' } },
			answer: () => ok({ results: [{ text: 'write to mario.rossi@acme.it', restored: 1 }] }),
		});
		assert.deepEqual(output[0].json, {
			text: 'write to tommaso.gallo@margie-6e5a.example',
			restoredText: 'write to mario.rossi@acme.it',
			restored: 1,
		});
	});

	it('keeps the binary data of an item', async () => {
		const binary = { data: { data: 'aGVsbG8=', mimeType: 'text/plain' } };
		const { output } = await run({
			items: [{ json: { text: 'hello' }, binary }],
			params: { operation: 'scan', field: 'text' },
			answer: () => ok({ results: [{ findings: [], counts: {} }] }),
		});
		assert.deepEqual(output[0].binary, binary);
	});

	it('forget gives one item with the values forgotten and unknown, added up over its calls', async () => {
		const items = Array.from({ length: 1200 }, (_, i) => ({ json: { value: `value ${i}` } }));
		const { output, calls } = await run({
			items,
			params: { operation: 'forget', valueField: 'value' },
			answer: (body) => ok({ forgotten: body.values.length - 1, unknown: 1 }),
		});
		assert.equal(calls.length, 2);
		assert.equal(output.length, 1);
		assert.deepEqual(output[0].json, { forgotten: 1198, unknown: 2 });
		assert.equal(output[0].pairedItem.length, 1200);
		assert.deepEqual(output[0].pairedItem[1199], { item: 1199 });
	});
});

describe('the errors', () => {
	it("a refusal is an error with the server's words and its status, never the token", async () => {
		await assert.rejects(
			run({
				items: texts(1),
				params: { operation: 'unmask', field: 'text' },
				answer: () => ({
					statusCode: 403,
					headers: {},
					body: { error: 'this token lacks the unmask permission' },
				}),
			}),
			(error) => {
				assert.match(error.message, /this token lacks the unmask permission/);
				assert.equal(error.httpCode, '403');
				assert.doesNotMatch(JSON.stringify(error), new RegExp(TOKEN));
				return true;
			},
		);
	});

	it('a 429 says how long the server asked to wait', async () => {
		await assert.rejects(
			run({
				items: texts(1),
				params: { operation: 'mask', field: 'text' },
				answer: () => ({
					statusCode: 429,
					headers: { 'retry-after': '7' },
					body: { error: 'latet: too many requests' },
				}),
			}),
			(error) => {
				assert.equal(error.httpCode, '429');
				assert.match(error.description, /7 s/);
				return true;
			},
		);
	});

	it("an answer that is not the applications API's is an error", async () => {
		for (const body of [
			'<html>a proxy</html>',
			{ results: [] },
			{ results: [{ text: 1, restored: 0 }] },
			{ results: [{ text: 'x' }] },
		]) {
			await assert.rejects(
				run({
					items: texts(1),
					params: { operation: 'unmask', field: 'text' },
					answer: () => ok(body),
				}),
				/not the applications API's/,
			);
		}
	});

	it('a call that does not go through is an error that does not quote the request', async () => {
		await assert.rejects(
			run({
				items: texts(1),
				params: { operation: 'scan', field: 'text' },
				answer: () => {
					const error = new Error('connect ECONNREFUSED 10.0.0.1:443');
					error.config = { headers: { Authorization: `Bearer ${TOKEN}` } };
					throw error;
				},
			}),
			(error) => {
				assert.match(error.message, /did not go through/);
				assert.doesNotMatch(JSON.stringify(error), new RegExp(TOKEN));
				return true;
			},
		);
	});

	it('an item without a text in the field is an error naming the item', async () => {
		await assert.rejects(
			run({
				items: [{ json: { text: 'a' } }, { json: { other: 'b' } }],
				params: { operation: 'scan', field: 'text' },
				answer: () => ok({ results: [{ findings: [], counts: {} }] }),
			}),
			(error) => {
				assert.match(error.message, /"text"/);
				assert.equal(error.context.itemIndex, 1);
				return true;
			},
		);
	});

	it('with Continue On Fail, an item without a text gets an error and the others are sent', async () => {
		const { output, calls } = await run({
			items: [{ json: { text: 'a' } }, { json: { text: 3 } }, { json: { text: 'c' } }],
			params: { operation: 'scan', field: 'text' },
			continueOnFail: true,
			answer: (body) => ok({ results: body.texts.map(() => ({ findings: [], counts: {} })) }),
		});
		assert.deepEqual(calls[0].options.body.texts, ['a', 'c']);
		assert.equal(output.length, 3);
		assert.match(output[1].json.error, /"text"/);
		assert.deepEqual(output[1].pairedItem, { item: 1 });
		assert.deepEqual(output[2].json.findings, []);
	});

	it('with Continue On Fail, the items of a refused call get its error and no text in clear', async () => {
		const { output } = await run({
			items: texts(1500),
			params: { operation: 'mask', field: 'text' },
			continueOnFail: true,
			answer: (body) =>
				body.texts[0] === 'text 0'
					? { statusCode: 507, headers: {}, body: { error: "this API key's vault is full" } }
					: ok({ results: body.texts.map((t) => ({ text: t, replacements: [], counts: {} })) }),
		});
		assert.equal(output.length, 1500);
		assert.deepEqual(Object.keys(output[0].json), ['error']);
		assert.match(output[0].json.error, /vault is full/);
		assert.deepEqual(output[999].pairedItem, { item: 999 });
		assert.equal(output[1000].json.text, 'text 1000');
	});
});

// What a Latet server of 0.18.0 or later answers to a checked unmask: each text as it came, nothing restored, no part
// of a name restored alone, nothing left; `fields(text, n)` changes the result of the nth text of the call.
function unmasked(fields = () => ({})) {
	return (body) =>
		ok({
			results: body.texts.map((text, n) => ({
				text,
				restored: 0,
				restored_parts: 0,
				unrestored: [],
				...fields(text, n),
			})),
		});
}

const NAME_PART = { type: 'PERSON', class: 'ner', start: 5, end: 12, reason: 'name-part' };
const NOT_CHECKED = { type: '', class: '', start: 0, end: 15, reason: 'not-checked' };
const MASK_EXPRESSION = "={{ $('Latet Mask').item.json.text }}";
// The fields a version 2 Unmask writes beside the text and restored, for a text with nothing left.
const CLEAN = { restoredParts: 0, unrestored: [], shownMismatch: false, sharedMaskedText: false };

describe('node version 2', () => {
	it('version 1 is unchanged', async () => {
		const { description } = new Latet();
		assert.deepEqual(description.version, [1, 2]);
		assert.equal(description.defaultVersion, 2);

		// n8n shows Masked Text and If a Fake May Be Left to version 2 alone, and gives version 1 one output
		const first = inWorkflow(1, { operation: 'unmask' });
		assert.equal('maskedText' in first.parameters, false);
		assert.deepEqual(first.outputs, ['main']);
		assert.equal(inWorkflow(2, { operation: 'unmask' }).parameters.maskedText, '');
		const stop = { ifFakeMayBeLeft: 'stop' };
		assert.deepEqual(inWorkflow(1, { operation: 'unmask', options: stop }).parameters.options, {});
		assert.deepEqual(
			inWorkflow(2, { operation: 'unmask', options: stop }).parameters.options,
			stop,
		);

		// against a server that answers what may be left, version 1 sends the texts alone and writes what 1.0.0 wrote,
		// whatever its hidden parameters hold
		const options = { ifFakeMayBeLeft: 'stop' };
		const { outputs, calls } = await run({
			items: [{ json: { text: 'Dear Tommaso Gallo' } }],
			params: {
				operation: 'unmask',
				field: 'text',
				maskedText: () => 'Dear Tommaso Gallo',
				options,
			},
			raw: { maskedText: MASK_EXPRESSION },
			answer: unmasked(() => ({
				text: 'Dear Mario Rossi',
				restored: 1,
				unrestored: [NAME_PART],
				shown_mismatch: true,
			})),
		});
		assert.deepEqual(calls[0].options.body, { texts: ['Dear Tommaso Gallo'] });
		assert.equal(outputs.length, 1);
		assert.deepEqual(outputs[0][0].json, { text: 'Dear Mario Rossi', restored: 1 });
	});

	it('unmask sends shown from Masked Text', async () => {
		const masked = ['masked 0', 'masked 1', 'masked 2'];
		const { calls } = await run({
			items: texts(3),
			version: 2,
			params: {
				operation: 'unmask',
				field: 'text',
				maskedText: (i) => masked[i],
				options: { batchSize: 2 },
			},
			raw: { maskedText: MASK_EXPRESSION },
			answer: unmasked(),
		});
		// each entry in the call of its text
		assert.deepEqual(
			calls.map((c) => c.options.body),
			[
				{ texts: ['text 0', 'text 1'], shown: ['masked 0', 'masked 1'], check: true },
				{ texts: ['text 2'], shown: ['masked 2'], check: true },
			],
		);
		// left empty, the call has no shown at all (the server refuses a null in its place)
		const empty = await run({
			items: texts(1),
			version: 2,
			params: { operation: 'unmask', field: 'text', maskedText: '' },
			answer: unmasked(),
		});
		assert.deepEqual(empty.calls[0].options.body, { texts: ['text 0'], check: true });
	});

	it('an expression resolving to nothing sends ""', async () => {
		// nothing, or anything but a text (a whole item's json, wired by mistake)
		const resolved = [undefined, null, { text: 'masked 2' }, 'masked 3'];
		const { calls } = await run({
			items: texts(4),
			version: 2,
			params: { operation: 'unmask', field: 'text', maskedText: (i) => resolved[i] },
			raw: { maskedText: '={{ $json.masked }}' },
			answer: unmasked(),
		});
		assert.deepEqual(calls[0].options.body, {
			texts: ['text 0', 'text 1', 'text 2', 'text 3'],
			shown: ['', '', '', 'masked 3'],
			check: true,
		});
	});

	it('an item with unrestored goes to Needs Review', async () => {
		const items = [
			{ json: { id: 0, text: 'Dear Tommaso Gallo' } },
			{ json: { id: 1, text: 'Dear Tommaso' } },
			{ json: { id: 2, text: 'call 3331234567' } },
		];
		const { outputs } = await run({
			items,
			version: 2,
			params: { operation: 'unmask', field: 'text' },
			answer: unmasked(
				(text, n) =>
					[
						{ text: 'Dear Mario Rossi', restored: 1 },
						// a field the API does not have is not copied to the item
						{ unrestored: [{ ...NAME_PART, value: 'Tommaso' }] },
						{ unrestored: [NOT_CHECKED] },
					][n],
			),
		});
		assert.equal(outputs.length, 2);
		assert.deepEqual(
			outputs[0].map((item) => item.json),
			[{ id: 0, text: 'Dear Mario Rossi', restored: 1, ...CLEAN }],
		);
		assert.deepEqual(
			outputs[1].map((item) => item.json),
			[
				{ id: 1, text: 'Dear Tommaso', restored: 0, ...CLEAN, unrestored: [NAME_PART] },
				{ id: 2, text: 'call 3331234567', restored: 0, ...CLEAN, unrestored: [NOT_CHECKED] },
			],
		);
		assert.deepEqual(
			outputs[1].map((item) => item.pairedItem),
			[{ item: 1 }, { item: 2 }],
		);
		// the two outputs n8n draws, by these names (Send to Needs Review is the default)
		assert.deepEqual(inWorkflow(2, { operation: 'unmask' }).outputs, ['Restored', 'Needs Review']);
	});

	it('shownMismatch goes to Needs Review', async () => {
		const { outputs } = await run({
			items: texts(2),
			version: 2,
			params: { operation: 'unmask', field: 'text', maskedText: (i) => `another text ${i}` },
			raw: { maskedText: MASK_EXPRESSION },
			answer: unmasked((text, n) => (n === 1 ? { shown_mismatch: true } : {})),
		});
		assert.deepEqual(
			outputs[0].map((item) => item.json.id),
			[0],
		);
		assert.deepEqual(
			outputs[1].map((item) => item.json),
			[{ id: 1, text: 'text 1', restored: 0, ...CLEAN, shownMismatch: true }],
		);
	});

	it('mark keeps one output', async () => {
		const options = { ifFakeMayBeLeft: 'mark' };
		const { outputs } = await run({
			items: texts(3),
			version: 2,
			params: { operation: 'unmask', field: 'text', options },
			answer: unmasked((text, n) => [{}, { unrestored: [NAME_PART] }, { shown_mismatch: true }][n]),
		});
		assert.equal(outputs.length, 1);
		assert.deepEqual(
			outputs[0].map((item) => [item.json.id, item.json.unrestored, item.json.shownMismatch]),
			[
				[0, [], false],
				[1, [NAME_PART], false],
				[2, [], true],
			],
		);
		assert.deepEqual(inWorkflow(2, { operation: 'unmask', options }).outputs, ['main']);
	});

	it('stop throws naming the item and no text', async () => {
		const items = [
			{ json: { text: 'Dear Tommaso Gallo' } },
			{ json: { text: 'Dear Tommaso, your card' } },
		];
		const masked = ['Dear Tommaso Gallo', 'Dear Tommaso Gallo, your card 4111'];
		const options = { ifFakeMayBeLeft: 'stop' };
		const params = { operation: 'unmask', field: 'text', maskedText: (i) => masked[i], options };
		const answer = unmasked((text, n) =>
			n === 0
				? { text: 'Dear Mario Rossi', restored: 1 }
				: { unrestored: [NAME_PART, NOT_CHECKED], shown_mismatch: true },
		);
		await assert.rejects(
			run({ items, version: 2, params, raw: { maskedText: MASK_EXPRESSION }, answer }),
			(error) => {
				assert.match(error.message, /^Item 1\b/);
				assert.equal(error.context.itemIndex, 1);
				assert.equal(
					error.description,
					'2 places where a fake may be left (1 name-part, 1 not-checked); ' +
						'the text holds a fake that its Masked Text does not',
				);
				// the error's timestamp left out, whose digits hold 4111 now and then
				const json = JSON.stringify(error, (key, field) => (key === 'timestamp' ? undefined : field));
				const told = `${json} ${error.message} ${error.description}`;
				for (const text of ['Tommaso', 'Gallo', 'Mario', 'Rossi', 'your card', '4111']) {
					assert.equal(told.includes(text), false, text);
				}
				return true;
			},
		);
		assert.deepEqual(inWorkflow(2, { operation: 'unmask', options }).outputs, ['main']);
		// with Continue On Fail the item gets the error and no text, and the others go on
		const { outputs } = await run({
			items,
			version: 2,
			params,
			raw: { maskedText: MASK_EXPRESSION },
			answer,
			continueOnFail: true,
		});
		assert.equal(outputs.length, 1);
		assert.equal(outputs[0][0].json.text, 'Dear Mario Rossi');
		assert.deepEqual(Object.keys(outputs[0][1].json), ['error']);
		assert.deepEqual(outputs[0][1].pairedItem, { item: 1 });
	});

	it('a server without unrestored fails version 2', async () => {
		// Latet before 0.18.0: the restored text and the count, nothing on what may be left
		const older = (body) =>
			ok({ results: body.texts.map(() => ({ text: 'Dear Mario Rossi', restored: 1 })) });
		const items = [{ json: { text: 'Dear Tommaso Gallo' } }];
		const params = { operation: 'unmask', field: 'text' };
		await assert.rejects(run({ items, version: 2, params, answer: older }), (error) => {
			const words = `${error.message} ${error.description}`;
			assert.match(words, /0\.18\.0/);
			assert.match(words, /[Uu]pgrade the Latet server/);
			assert.match(words, /version 1/);
			const told = `${JSON.stringify(error)} ${words}`;
			for (const text of ['Tommaso', 'Gallo', 'Mario', 'Rossi']) {
				assert.equal(told.includes(text), false, text);
			}
			return true;
		});
		// with Continue On Fail its items get the error and no text, in Needs Review
		const { outputs } = await run({
			items,
			version: 2,
			params,
			answer: older,
			continueOnFail: true,
		});
		assert.deepEqual(outputs[0], []);
		assert.deepEqual(Object.keys(outputs[1][0].json), ['error']);
		assert.match(outputs[1][0].json.error, /0\.18\.0/);
	});

	it('an answer whose unrestored is not a list of places is not the API', async () => {
		for (const fields of [
			{ unrestored: null },
			{ unrestored: [{ type: 'PERSON', class: 'ner', start: 5, end: 12 }] },
			{ unrestored: [{ ...NAME_PART, start: -1 }] },
			{ shown_mismatch: 'true' },
			{ restored_parts: -1 },
			{ restored_parts: '1' },
			{ restored_parts: null },
		]) {
			await assert.rejects(
				run({
					items: texts(1),
					version: 2,
					params: { operation: 'unmask', field: 'text' },
					answer: unmasked(() => fields),
				}),
				/not the applications API's/,
			);
		}
	});

	it('a Masked Text that cannot be read sends its item to Needs Review, in fixed words', async () => {
		// n8n's error for an expression it cannot resolve may quote what it read
		const unreadable = () => {
			throw new Error('Unexpected token \'D\', "Dear Tommaso" is not valid JSON');
		};
		const params = {
			operation: 'unmask',
			field: 'text',
			maskedText: (i) => (i === 1 ? unreadable() : `masked ${i}`),
		};
		const raw = { maskedText: MASK_EXPRESSION };
		const { outputs, calls } = await run({
			items: texts(3),
			version: 2,
			params,
			raw,
			answer: unmasked(),
			continueOnFail: true,
		});
		assert.deepEqual(calls[0].options.body, {
			texts: ['text 0', 'text 2'],
			shown: ['masked 0', 'masked 2'],
			check: true,
		});
		assert.deepEqual(
			outputs[0].map((item) => item.json.id),
			[0, 2],
		);
		assert.deepEqual(outputs[1], [
			{ json: { error: 'Item 1: its Masked Text could not be read' }, pairedItem: { item: 1 } },
		]);
		// without Continue On Fail the node stops on it, in the same words
		await assert.rejects(
			run({ items: texts(3), version: 2, params, raw, answer: unmasked() }),
			(error) => {
				assert.equal(error.message, 'Item 1: its Masked Text could not be read');
				assert.equal(error.context.itemIndex, 1);
				assert.equal(`${JSON.stringify(error)} ${error.description}`.includes('Tommaso'), false);
				return true;
			},
		);
	});

	it('credentials that cannot be read send every item to Needs Review', async () => {
		const credentials = new Error('Node "Latet" does not have any credentials set');
		const params = { operation: 'unmask', field: 'text' };
		const words = 'The Latet API credentials could not be read';
		const { outputs, calls } = await run({
			items: texts(2),
			version: 2,
			params,
			credentials,
			answer: unmasked(),
			continueOnFail: true,
		});
		assert.equal(calls.length, 0);
		assert.deepEqual(outputs, [
			[],
			[0, 1].map((item) => ({ json: { error: words }, pairedItem: { item } })),
		]);
		// with Mark the Item, on its one output
		const marked = await run({
			items: texts(2),
			version: 2,
			params: { ...params, options: { ifFakeMayBeLeft: 'mark' } },
			credentials,
			answer: unmasked(),
			continueOnFail: true,
		});
		assert.deepEqual(
			marked.outputs.map((output) => output.map((item) => item.json)),
			[[{ error: words }, { error: words }]],
		);
		// without Continue On Fail the node stops on it
		await assert.rejects(
			run({ items: texts(2), version: 2, params, credentials, answer: unmasked() }),
			new RegExp(words),
		);
	});

	it('options or a text field that cannot be read go to Needs Review too', async () => {
		const unreadable = () => {
			throw new Error('Referenced node is unexecuted');
		};
		// a text field whose expression fails for item 1: that item alone
		const field = (i) => (i === 1 ? unreadable() : 'text');
		const one = await run({
			items: texts(3),
			version: 2,
			params: { operation: 'unmask', field },
			answer: unmasked(),
			continueOnFail: true,
		});
		assert.deepEqual(
			one.outputs[0].map((item) => item.json.id),
			[0, 2],
		);
		assert.deepEqual(one.outputs[1], [
			{ json: { error: 'Item 1: its Text Field could not be read' }, pairedItem: { item: 1 } },
		]);
		// options whose expression fails (Batch Size, Output Field): every item, as a call's settings are the first item's
		const all = await run({
			items: texts(2),
			version: 2,
			params: { operation: 'unmask', field: 'text', options: unreadable },
			answer: unmasked(),
			continueOnFail: true,
		});
		assert.equal(all.calls.length, 0);
		assert.deepEqual(all.outputs, [
			[],
			[0, 1].map((item) => ({
				json: { error: "The node's options could not be read" },
				pairedItem: { item },
			})),
		]);
		// the options of an item, readable for the first: that item alone, by the label the editor shows
		const options = (i) => (i === 1 ? unreadable() : {});
		const some = await run({
			items: texts(3),
			version: 2,
			params: { operation: 'unmask', field: 'text', options },
			answer: unmasked(),
			continueOnFail: true,
		});
		assert.deepEqual(some.outputs[1], [
			{ json: { error: 'Item 1: its Options could not be read' }, pairedItem: { item: 1 } },
		]);
	});

	it('other operations keep one output', async () => {
		const scan = await run({
			items: texts(1),
			version: 2,
			params: { operation: 'scan', field: 'text' },
			answer: () => ok({ results: [{ findings: [], counts: {} }] }),
		});
		const mask = await run({
			items: texts(1),
			version: 2,
			params: { operation: 'mask', field: 'text' },
			answer: (body) =>
				ok({ results: body.texts.map((t) => ({ text: t, replacements: [], counts: {} })) }),
		});
		const forget = await run({
			items: [{ json: { value: 'mario.rossi@acme.it' } }],
			version: 2,
			params: { operation: 'forget', valueField: 'value' },
			answer: () => ok({ forgotten: 1, unknown: 0 }),
		});
		for (const { outputs, calls } of [scan, mask, forget]) {
			assert.equal(outputs.length, 1);
			assert.equal(outputs[0].length, 1);
			assert.equal('shown' in calls[0].options.body, false);
		}
		for (const operation of ['scan', 'mask', 'forget']) {
			assert.deepEqual(inWorkflow(2, { operation }).outputs, ['main']);
			assert.equal('maskedText' in inWorkflow(2, { operation }).parameters, false);
		}
	});
});

// The options of the collection Options that n8n shows a node, each as its name and its default.
function shownOptions(version, parameters) {
	const latet = new Latet();
	const collection = latet.description.properties.find((p) => p.name === 'options');
	const node = { typeVersion: version };
	return collection.options
		.filter((option) =>
			NodeHelpers.displayParameter(
				parameters.options ?? {},
				option,
				node,
				latet.description,
				parameters,
			),
		)
		.map((option) => [option.name, option.default]);
}

// Masked Text expressions that read another item than the one unmasked, as n8n writes them.
const OTHER_ITEM = [
	"={{ $('Latet Mask').first().json.text }}",
	"={{ $('Latet Mask').last().json.text }}",
	"={{ $('Latet Mask').all()[0].json.text }}",
	"={{ $items('Latet Mask')[0].json.text }}",
	'={{ $input.first().json.masked }}',
	"={{ $('Latet Mask').itemMatching(0).json.text }}",
	"={{ $('Latet Mask') . first ( ).json.text }}",
	'={{ $input.all()[0].json.masked }}',
	"={{ $('Latet Mask').all().at(0).json.text }}",
	"={{ $('Latet Mask').all()?.[1].json.text }}",
	'={{ $node["Latet Mask"].first().json.text }}',
	// positional, not paired: the Mask node's i-th item, which a Filter or a failed item before Unmask shifts
	"={{ $('Latet Mask').all()[$itemIndex].json.text }}",
	"={{ $('Latet Mask').all().first().json.text }}",
	"={{ $('Latet Mask').all().slice(-1)[0].json.text }}",
	"={{ $('Latet Mask')['first']().json.text }}",
	'={{ $("Latet Mask")["all"]()[$itemIndex].json.text }}',
	"={{ $node['Latet Mask'].json.text }}",
	'={{ $node["Latet Mask"]["json"]["text"] }}',
	"={{ $('Latet (Mask)').first().json.text }}",
	"={{ $('Latet (Mask)').all()[$itemIndex].json.text }}",
	'={{ $input.all().first().json.masked }}',
	'={{ $input.all().slice(-1)[0].json.masked }}',
	// re-review P2-42: .data reads as .json does, the dot form of $node, and ?. before the call
	'={{ $node["Latet Mask"].data.text }}',
	'={{ $node.LatetMask.json.text }}',
	"={{ $('Latet Mask').all?.()[$itemIndex].json.text }}",
	"={{ $('Latet Mask').first?.().json.text }}",
	'={{ $input.last?.().json.masked }}',
];

// Masked Text expressions that read the item's own, or a list or a text of it, and a fixed Masked Text: not refused.
const OWN_ITEM = [
	MASK_EXPRESSION,
	'={{ $json.masked }}',
	"={{ $('Latet Mask').item.json.parts.first() }}",
	"={{ $('Latet Mask').item.json.parts.last() }}",
	"={{ $('Latet Mask').itemMatching($itemIndex).json.text }}",
	"={{ $('Latet (Mask)').item.json.text }}",
	'={{ $input.all()[$itemIndex].json.masked }}',
	'={{ $input.item.json.masked }}',
	"Dear customer, read $('Latet Mask').first() and $input.all()[0] here",
];

describe('a Masked Text of another item', () => {
	it('an expression that reads another item fails, naming .item and the option', async () => {
		const items = customers(2);
		for (const expression of OTHER_ITEM) {
			const params = { operation: 'unmask', field: 'text', maskedText: () => 'Dear Luca Bianchi' };
			const raw = { maskedText: expression };
			const calls = [];
			await assert.rejects(
				run({
					items,
					version: 2,
					params,
					raw,
					answer: (body) => {
						calls.push(body);
						return unmasked()(body);
					},
				}),
				(error) => {
					assert.match(error.message, /\.item\b/, expression);
					assert.match(error.message, /\.itemMatching\(\$itemIndex\)/, expression);
					assert.match(error.message, /One Masked Text for All Items/, expression);
					quotesNone(error);
					assert.equal(`${JSON.stringify(error)} ${error.description}`.includes('Luca'), false);
					return true;
				},
			);
			assert.equal(calls.length, 0, expression);
			// with Continue On Fail, every item gets the error on Needs Review, and no call is made
			const failing = await run({
				items,
				version: 2,
				params,
				raw,
				answer: unmasked(),
				continueOnFail: true,
			});
			assert.equal(failing.calls.length, 0);
			assert.deepEqual(failing.outputs[0], []);
			assert.equal(failing.outputs[1].length, 2);
			assert.deepEqual(
				failing.outputs[1].map((item) => [Object.keys(item.json), item.pairedItem]),
				[
					[['error'], { item: 0 }],
					[['error'], { item: 1 }],
				],
			);
			assert.match(failing.outputs[1][0].json.error, /\.item\b/);
		}
		// the item's own (a list or a text of it included), a fixed Masked Text (no expression), and version 1, which
		// never sends shown, are not refused
		for (const [version, expression] of [...OWN_ITEM.map((own) => [2, own]), [1, OTHER_ITEM[0]]]) {
			const { calls } = await run({
				items: texts(2),
				version,
				params: { operation: 'unmask', field: 'text', maskedText: (i) => `masked ${i}` },
				raw: { maskedText: expression },
				answer: unmasked(),
			});
			assert.equal(calls.length, 1, expression);
		}
	});

	it('items of different texts and one Masked Text go to Needs Review, across the calls of the run', async () => {
		const items = [
			{ json: { id: 0, text: 'Dear Luca, your refund' } },
			{ json: { id: 1, text: 'Dear Luca, your card' } },
			{ json: { id: 2, text: 'the same answer' } },
			{ json: { id: 3, text: 'the same answer' } },
			{ json: { id: 4, text: 'Dear Anna' } },
			{ json: { id: 5, text: 'Dear Luca, your order' } },
			{ json: { id: 6, text: 'Dear Piero' } },
		];
		// item 5 shares item 0's masked text in another call (Batch Size 2); items 2 and 3 have one text; item 6 got
		// nothing from its expression
		const luca = 'Dear Luca Bianchi';
		const masked = [luca, luca, 'same', 'same', 'Dear Anna Neri', luca, undefined];
		const { outputs, calls } = await run({
			items,
			version: 2,
			params: {
				operation: 'unmask',
				field: 'text',
				maskedText: (i) => masked[i],
				options: { batchSize: 2 },
			},
			raw: { maskedText: '={{ $json.masked }}' },
			answer: unmasked(),
		});
		// a shared item's text goes with no masked text (null), so that nothing of another item is in its scope; the
		// call is still checked
		assert.deepEqual(
			calls.map((c) => c.options.body),
			[
				{ texts: [items[0].json.text, items[1].json.text], shown: [null, null], check: true },
				{ texts: ['the same answer', 'the same answer'], shown: ['same', 'same'], check: true },
				{ texts: ['Dear Anna', items[5].json.text], shown: ['Dear Anna Neri', null], check: true },
				{ texts: ['Dear Piero'], shown: [''], check: true },
			],
		);
		assert.deepEqual(
			outputs[0].map((item) => item.json.id),
			[2, 3, 4, 6],
		);
		assert.deepEqual(
			outputs[1].map((item) => [item.json.id, item.json.sharedMaskedText]),
			[
				[0, true],
				[1, true],
				[5, true],
			],
		);
		assert.equal(outputs[0][0].json.sharedMaskedText, false);
		// Mark the Item marks them; Stop the Workflow stops on the first, naming it and no text
		const marked = await run({
			items,
			version: 2,
			params: {
				operation: 'unmask',
				field: 'text',
				maskedText: (i) => masked[i],
				options: { ifFakeMayBeLeft: 'mark' },
			},
			raw: { maskedText: '={{ $json.masked }}' },
			answer: unmasked(),
		});
		assert.deepEqual(
			marked.outputs.map((output) => output.map((item) => item.json.sharedMaskedText)),
			[[true, true, false, false, false, true, false]],
		);
		await assert.rejects(
			run({
				items,
				version: 2,
				params: {
					operation: 'unmask',
					field: 'text',
					maskedText: (i) => masked[i],
					options: { ifFakeMayBeLeft: 'stop' },
				},
				raw: { maskedText: '={{ $json.masked }}' },
				answer: unmasked(),
			}),
			(error) => {
				assert.match(error.message, /^Item 0\b/);
				assert.match(error.description, /Masked Text/);
				for (const text of ['Luca', 'Bianchi', 'refund']) {
					assert.equal(`${JSON.stringify(error)} ${error.description}`.includes(text), false, text);
				}
				return true;
			},
		);
	});

	it('one item alone is untouched', async () => {
		const { outputs } = await run({
			items: [{ json: { id: 0, text: 'Dear Luca' } }],
			version: 2,
			params: { operation: 'unmask', field: 'text', maskedText: () => 'Dear Luca Bianchi' },
			raw: { maskedText: MASK_EXPRESSION },
			answer: unmasked(),
		});
		assert.deepEqual(
			outputs.map((output) => output.map((item) => item.json.id)),
			[[0], []],
		);
	});

	it('an item that failed is left out of the sharing rule', async () => {
		// item 1 has no text (Continue On Fail): items 0 and 2, of one text, share their Masked Text with no other text
		const items = [
			{ json: { id: 0, text: 'the same answer' } },
			{ json: { id: 1, other: 'Dear Luca' } },
			{ json: { id: 2, text: 'the same answer' } },
		];
		const { outputs, calls } = await run({
			items,
			version: 2,
			params: { operation: 'unmask', field: 'text', maskedText: () => 'Dear Luca Bianchi' },
			raw: { maskedText: MASK_EXPRESSION },
			answer: unmasked(),
			continueOnFail: true,
		});
		assert.deepEqual(calls[0].options.body.shown, ['Dear Luca Bianchi', 'Dear Luca Bianchi']);
		assert.deepEqual(
			outputs[0].map((item) => [item.json.id, item.json.sharedMaskedText]),
			[
				[0, false],
				[2, false],
			],
		);
		assert.deepEqual(
			outputs[1].map((item) => [Object.keys(item.json), item.pairedItem]),
			[[['error'], { item: 1 }]],
		);
	});

	it('One Masked Text for All Items allows both', async () => {
		// a shared prompt read with .first(), or an answer split into items: every item has one Masked Text
		const options = { oneMaskedTextForAllItems: true };
		const items = texts(3);
		const { outputs, calls } = await run({
			items,
			version: 2,
			params: {
				operation: 'unmask',
				field: 'text',
				maskedText: () => 'the shared prompt',
				options,
			},
			raw: { maskedText: OTHER_ITEM[0] },
			answer: unmasked(),
		});
		assert.deepEqual(calls[0].options.body.shown, [
			'the shared prompt',
			'the shared prompt',
			'the shared prompt',
		]);
		assert.deepEqual(
			outputs[0].map((item) => [item.json.id, item.json.sharedMaskedText]),
			[
				[0, false],
				[1, false],
				[2, false],
			],
		);
		assert.deepEqual(outputs[1], []);
		// shown to an Unmask of version 2 alone, off by default
		assert.deepEqual(
			shownOptions(2, { operation: 'unmask' }).find(([name]) => name === 'oneMaskedTextForAllItems'),
			['oneMaskedTextForAllItems', false],
		);
		for (const [version, operation] of [
			[1, 'unmask'],
			[2, 'mask'],
		]) {
			const names = shownOptions(version, { operation }).map(([name]) => name);
			assert.equal(names.includes('oneMaskedTextForAllItems'), false);
		}
		const { description } = new Latet();
		const option = description.properties
			.find((p) => p.name === 'options')
			.options.find((o) => o.name === 'oneMaskedTextForAllItems');
		assert.equal(option.displayName, 'One Masked Text for All Items');
		assert.equal(option.type, 'boolean');
	});
});

describe('a name used alone', () => {
	const items = [
		{ json: { id: 0, text: 'Dear Luca, your refund' } },
		{ json: { id: 1, text: 'Dear Luca Bianchi' } },
	];
	const masked = ['Dear Tommaso Gallo', 'Dear Tommaso Gallo, your card'];
	// item 0 got its first name back alone, item 1 the whole name
	const answer = unmasked((text, n) =>
		n === 0 ? { text: 'Dear Mario, your refund', restored: 1, restored_parts: 1 } : { restored: 1 },
	);
	const params = (options) => ({
		operation: 'unmask',
		field: 'text',
		maskedText: (i) => masked[i],
		options,
	});
	const raw = { maskedText: MASK_EXPRESSION };

	it('restoredParts counts the parts of names restored alone, and restore is the default', async () => {
		const { outputs } = await run({ items, version: 2, params: params({}), raw, answer });
		assert.deepEqual(
			outputs[0].map((item) => item.json),
			[
				{ id: 0, text: 'Dear Mario, your refund', restored: 1, ...CLEAN, restoredParts: 1 },
				{ id: 1, text: 'Dear Luca Bianchi', restored: 1, ...CLEAN },
			],
		);
		assert.deepEqual(outputs[1], []);
		const option = shownOptions(2, { operation: 'unmask' }).find(([name]) => name === 'nameUsedAlone');
		assert.deepEqual(option, ['nameUsedAlone', 'restore']);
		assert.equal(
			shownOptions(1, { operation: 'unmask' }).some(([name]) => name === 'nameUsedAlone'),
			false,
		);
		const { description } = new Latet();
		const choice = description.properties
			.find((p) => p.name === 'options')
			.options.find((o) => o.name === 'nameUsedAlone');
		assert.equal(choice.displayName, 'A Name Used Alone');
		assert.deepEqual(
			choice.options.map((o) => o.value),
			['restore', 'review'],
		);
	});

	it('review sends an item with a part restored alone to Needs Review', async () => {
		const { outputs } = await run({
			items,
			version: 2,
			params: params({ nameUsedAlone: 'review' }),
			raw,
			answer,
		});
		assert.deepEqual(
			outputs.map((output) => output.map((item) => [item.json.id, item.json.restoredParts])),
			[[[1, 0]], [[0, 1]]],
		);
		// with Stop the Workflow, an error that counts the parts, never a text
		await assert.rejects(
			run({
				items,
				version: 2,
				params: params({ nameUsedAlone: 'review', ifFakeMayBeLeft: 'stop' }),
				raw,
				answer,
			}),
			(error) => {
				assert.match(error.message, /^Item 0\b/);
				assert.equal(error.description, '1 part of a name restored alone');
				for (const text of ['Mario', 'Luca', 'Tommaso', 'refund']) {
					assert.equal(`${JSON.stringify(error)} ${error.description}`.includes(text), false, text);
				}
				return true;
			},
		);
	});

	it('a result without restored_parts writes null, which review sends to Needs Review', async () => {
		const without = (body) =>
			ok({ results: body.texts.map((text) => ({ text, restored: 0, unrestored: [] })) });
		const restore = await run({ items, version: 2, params: params({}), raw, answer: without });
		assert.deepEqual(
			restore.outputs[0].map((item) => item.json.restoredParts),
			[null, null],
		);
		const review = await run({
			items,
			version: 2,
			params: params({ nameUsedAlone: 'review' }),
			raw,
			answer: without,
		});
		assert.deepEqual(
			review.outputs.map((output) => output.map((item) => item.json.id)),
			[[], [0, 1]],
		);
		// Stop the Workflow says the server did not count them, not that parts came back
		await assert.rejects(
			run({
				items,
				version: 2,
				params: params({ nameUsedAlone: 'review', ifFakeMayBeLeft: 'stop' }),
				raw,
				answer: without,
			}),
			(error) => {
				assert.equal(error.description, 'the server did not count the parts of names restored alone');
				return true;
			},
		);
	});
});

describe('the reason number and the batch size of a version 2 Unmask', () => {
	it('the reason number goes to Needs Review', async () => {
		const NUMBER = { type: 'DATA', class: 'struct', start: 10, end: 15, reason: 'number' };
		const { outputs } = await run({
			items: texts(2),
			version: 2,
			params: { operation: 'unmask', field: 'text' },
			answer: unmasked((text, n) => (n === 1 ? { unrestored: [NUMBER] } : {})),
		});
		assert.deepEqual(
			outputs[1].map((item) => [item.json.id, item.json.unrestored]),
			[[1, [NUMBER]]],
		);
	});

	it("a version 2 Unmask has a Batch Size option of its own, of 100", async () => {
		const batchSizes = (version, operation) =>
			shownOptions(version, { operation }).filter(([name]) => name === 'batchSize');
		assert.deepEqual(batchSizes(2, 'unmask'), [['batchSize', 100]]);
		for (const operation of ['forget', 'mask', 'scan']) {
			assert.deepEqual(batchSizes(2, operation), [['batchSize', 1000]], operation);
			assert.deepEqual(batchSizes(1, operation), [['batchSize', 1000]], operation);
		}
		assert.deepEqual(batchSizes(1, 'unmask'), [['batchSize', 1000]]);
		// n8n keeps a Batch Size that is set in every version and operation
		for (const [version, operation] of [
			[2, 'unmask'],
			[1, 'unmask'],
			[2, 'scan'],
		]) {
			assert.deepEqual(
				inWorkflow(version, { operation, options: { batchSize: 300 } }).parameters.options,
				{ batchSize: 300 },
			);
		}
	});

	it('the options are labelled in Title Case', () => {
		const { description } = new Latet();
		const collection = description.properties.find((p) => p.name === 'options');
		assert.equal(collection.displayName, 'Options');
		for (const option of collection.options) {
			for (const word of option.displayName.split(' ')) {
				if (['a', 'an', 'the', 'for', 'of', 'to', 'in', 'on', 'and', 'or'].includes(word)) continue;
				assert.match(word, /^[A-Z]/, option.displayName);
			}
		}
	});
});

// Under Continue On Fail, an error that leaves execute makes n8n pass the items the node received on its first output
// (a Mask's texts in clear, toward the model), so the node lets none out. These texts name a customer, so that a word
// of theirs would show in an error or an item.
const CLEAR = ['Tommaso', 'Gallo', 'your card', '4111'];

function customers(n, field = 'text') {
	return Array.from({ length: n }, (_, i) => ({
		json: { id: i, [field]: `Dear Tommaso Gallo, your card 4111 is blocked (${i})` },
	}));
}

// An expression n8n cannot resolve, whose error quotes what it read, as V8's JSON.parse does.
function quoting() {
	throw new Error('Unexpected token \'D\', "Dear Tommaso Gallo, your card 4111" is not valid JSON');
}

// That nothing the node gives (an output, an error) holds a word of the texts. An n8n error's timestamp (milliseconds)
// is left out: its digits hold 4111 now and then.
function quotesNone(given) {
	const read = (value) => JSON.stringify(value, (key, field) => (key === 'timestamp' ? undefined : field));
	const told =
		given instanceof Error ? `${read(given)} ${given.message} ${given.description}` : read(given);
	for (const word of CLEAR) assert.equal(told.includes(word), false, word);
}

const masks = (body) =>
	ok({
		results: body.texts.map(() => ({
			text: 'Dear Luca Bianchi, the card 5500 is blocked',
			replacements: [],
			counts: {},
		})),
	});

const failed = (item, error) => ({ json: { error }, pairedItem: { item } });

describe('no item passes unprocessed under Continue On Fail', () => {
	it('mask under continue on fail never passes a text on when its credentials cannot be read', async () => {
		// n8n resolves an expression of the credentials against the first item: its error may quote it
		const credentials = new Error('Unexpected token \'D\', "Dear Tommaso Gallo" is not valid JSON');
		const words = 'The Latet API credentials could not be read';
		const params = { operation: 'mask', field: 'text' };
		for (const version of [1, 2]) {
			const { outputs, calls } = await run({
				items: customers(2),
				version,
				params,
				credentials,
				answer: masks,
				continueOnFail: true,
			});
			assert.equal(calls.length, 0);
			assert.deepEqual(outputs, [[failed(0, words), failed(1, words)]]);
			await assert.rejects(
				run({ items: customers(2), version, params, credentials, answer: masks }),
				(error) => {
					assert.equal(error.message, words);
					quotesNone(error);
					return true;
				},
			);
		}
	});

	it('mask under continue on fail never passes a text on when its text field cannot be read', async () => {
		// an expression that fails for item 1: that item gets the error alone, the others are masked
		const params = { operation: 'mask', field: (i) => (i === 1 ? quoting() : 'text') };
		const words = 'Item 1: its Text Field could not be read';
		const items = customers(3);
		for (const version of [1, 2]) {
			const { outputs, calls } = await run({
				items,
				version,
				params,
				answer: masks,
				continueOnFail: true,
			});
			assert.deepEqual(calls[0].options.body.texts, [items[0].json.text, items[2].json.text]);
			assert.equal(outputs.length, 1);
			assert.deepEqual(outputs[0][1], failed(1, words));
			assert.deepEqual(
				outputs[0].map((item) => item.json.id),
				[0, undefined, 2],
			);
			quotesNone(outputs);
			await assert.rejects(run({ items, version, params, answer: masks }), (error) => {
				assert.equal(error.message, words);
				assert.equal(error.context.itemIndex, 1);
				quotesNone(error);
				return true;
			});
		}
	});

	it('version 1 unmask under continue on fail gives error items, not the received ones', async () => {
		const restores = (body) =>
			ok({ results: body.texts.map(() => ({ text: 'Dear Mario Rossi', restored: 1 })) });
		const items = customers(3);
		// a text field whose expression fails for item 1
		const field = (i) => (i === 1 ? quoting() : 'text');
		const one = await run({
			items,
			params: { operation: 'unmask', field },
			answer: restores,
			continueOnFail: true,
		});
		assert.equal(one.outputs.length, 1);
		assert.deepEqual(one.outputs[0][1], failed(1, 'Item 1: its Text Field could not be read'));
		assert.deepEqual(one.outputs[0][2].json, { id: 2, text: 'Dear Mario Rossi', restored: 1 });
		quotesNone(one.outputs);
		// credentials or options that cannot be read: every item, no call
		const credentials = new Error('Node does not have any credentials set');
		const words = 'The Latet API credentials could not be read';
		const params = { operation: 'unmask', field: 'text' };
		const none = await run({ items, params, credentials, answer: restores, continueOnFail: true });
		assert.equal(none.calls.length, 0);
		assert.deepEqual(none.outputs, [[0, 1, 2].map((item) => failed(item, words))]);
		const options = await run({
			items,
			params: { ...params, options: quoting },
			answer: restores,
			continueOnFail: true,
		});
		assert.equal(options.calls.length, 0);
		assert.deepEqual(options.outputs, [
			[0, 1, 2].map((item) => failed(item, "The node's options could not be read")),
		]);
		// without Continue On Fail, the same words, never n8n's
		await assert.rejects(
			run({ items, params: { operation: 'unmask', field }, answer: restores }),
			(error) => {
				assert.equal(error.message, 'Item 1: its Text Field could not be read');
				assert.equal(error.context.itemIndex, 1);
				quotesNone(error);
				return true;
			},
		);
	});

	it('scan under continue on fail never passes a text on when its kind or options cannot be read', async () => {
		// Kind fails for item 0, the options for item 2 (they read for item 0, which the call's settings come from)
		const params = {
			operation: 'scan',
			field: 'text',
			kind: (i) => (i === 0 ? quoting() : 'prose'),
			options: (i) => (i === 2 ? quoting() : {}),
		};
		const items = customers(3);
		const scans = (body) => ok({ results: body.texts.map(() => ({ findings: [], counts: {} })) });
		for (const version of [1, 2]) {
			const { outputs, calls } = await run({
				items,
				version,
				params,
				answer: scans,
				continueOnFail: true,
			});
			assert.deepEqual(calls[0].options.body.texts, [items[1].json.text]);
			assert.equal(outputs.length, 1);
			assert.deepEqual(outputs[0][0], failed(0, 'Item 0: its Kind could not be read'));
			assert.deepEqual(outputs[0][2], failed(2, 'Item 2: its Options could not be read'));
			quotesNone([outputs[0][0], outputs[0][2]]);
			await assert.rejects(run({ items, version, params, answer: scans }), (error) => {
				assert.equal(error.message, 'Item 0: its Kind could not be read');
				assert.equal(error.context.itemIndex, 0);
				quotesNone(error);
				return true;
			});
		}
	});

	it('forget under continue on fail never passes a value on when its value field cannot be read', async () => {
		const items = ['tommaso.gallo@acme.it', 'Tommaso Gallo', 'IT60X0542811101000000123456'].map(
			(value) => ({ json: { value } }),
		);
		const params = { operation: 'forget', valueField: (i) => (i === 1 ? quoting() : 'value') };
		const words = 'Item 1: its Value Field could not be read';
		for (const version of [1, 2]) {
			const { outputs, calls } = await run({
				items,
				version,
				params,
				answer: () => ok({ forgotten: 1, unknown: 1 }),
				continueOnFail: true,
			});
			assert.deepEqual(calls[0].options.body.values, [items[0].json.value, items[2].json.value]);
			assert.deepEqual(outputs, [
				[
					failed(1, words),
					{ json: { forgotten: 1, unknown: 1 }, pairedItem: [{ item: 0 }, { item: 2 }] },
				],
			]);
			await assert.rejects(
				run({ items, version, params, answer: () => ok({ forgotten: 1, unknown: 1 }) }),
				(error) => {
					assert.equal(error.message, words);
					quotesNone(error);
					return true;
				},
			);
		}
	});

	it('an operation or options that cannot be read give every item an error, in every operation', async () => {
		const items = customers(2);
		const answer = () => {
			throw new Error('no call is made');
		};
		for (const version of [1, 2]) {
			for (const operation of ['forget', 'mask', 'scan', 'unmask']) {
				const { outputs, calls } = await run({
					items,
					version,
					params: { operation, field: 'text', valueField: 'text', options: quoting },
					answer,
					continueOnFail: true,
				});
				assert.equal(calls.length, 0);
				const every = [0, 1].map((item) => failed(item, "The node's options could not be read"));
				// a version 2 Unmask puts them on Needs Review
				assert.deepEqual(outputs, version === 2 && operation === 'unmask' ? [[], every] : [every]);
			}
			// the editor gives the operation no expression, but a workflow's JSON may: one output, as nothing says more
			const params = { operation: quoting, field: 'text' };
			const words = "The node's operation could not be read";
			const { outputs, calls } = await run({
				items,
				version,
				params,
				answer,
				continueOnFail: true,
			});
			assert.equal(calls.length, 0);
			assert.deepEqual(outputs, [[failed(0, words), failed(1, words)]]);
			await assert.rejects(run({ items, version, params, answer }), (error) => {
				assert.equal(error.message, words);
				quotesNone(error);
				return true;
			});
		}
	});

	it('an item without a text names its field only when the field is typed, not an expression', async () => {
		// Text Field as an expression that reads the text ({{ $json.text }}, as dragging the field from the input
		// writes it), which gives the text itself as the name of the field
		const items = customers(2);
		const params = { operation: 'mask', field: (i) => items[i].json.text };
		const raw = { field: '={{ $json.text }}' };
		const words = 'Item 0 has no text in the field its Text Field expression names';
		const { outputs, calls } = await run({
			items,
			params,
			raw,
			answer: masks,
			continueOnFail: true,
		});
		assert.equal(calls.length, 0);
		assert.deepEqual(outputs[0][0], failed(0, words));
		quotesNone(outputs);
		await assert.rejects(run({ items, params, raw, answer: masks }), (error) => {
			assert.equal(error.message, words);
			assert.equal(error.context.itemIndex, 0);
			quotesNone(error);
			return true;
		});
	});
});

describe('a field named like a result field (node version 2)', () => {
	const unmasked = (body) => ok({ results: body.texts.map((text) => ({ text, restored: 0, unrestored: [] })) });
	const cases = [
		['unmask', { field: 'text', options: { outputField: 'restored' } }, 'Output Field', 'shownMismatch'],
		['unmask', { field: 'unrestored', options: {} }, 'Text Field', 'restoredParts'],
		['mask', { field: 'text', options: { outputField: 'counts' } }, 'Output Field', 'replacements'],
		['scan', { field: 'findings', options: {} }, 'Text Field', 'counts'],
	];
	for (const [operation, params, label, other] of cases) {
		it(`${operation}: refuses a ${label} that the result would overwrite, before any call`, async () => {
			const field = params.field;
			const calls = [];
			await assert.rejects(
				run({
					items: [{ json: { [field]: 'Dear Luca Bianchi' } }],
					version: 2,
					params: { operation, ...params },
					answer: (body) => {
						calls.push(body);
						return unmasked(body);
					},
				}),
				(error) => {
					assert.match(error.message, new RegExp(label), operation);
					assert.match(error.message, new RegExp(other), operation);
					assert.equal(`${error.message} ${error.description}`.includes('Luca'), false);
					return true;
				},
			);
			assert.equal(calls.length, 0);
		});
	}

	it('version 1 is unchanged: its result overwrites such a field, as its README says', async () => {
		const { output } = await run({
			items: [{ json: { text: 'Dear Luca' } }],
			params: { operation: 'unmask', field: 'text', options: { outputField: 'restored' } },
			answer: () => ok({ results: [{ text: 'Dear Mario', restored: 1 }] }),
		});
		assert.deepEqual(output[0].json, { text: 'Dear Luca', restored: 1 });
	});
});
