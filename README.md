# @latet-ai/n8n-nodes-latet

n8n community nodes for the applications API of a [Latet](https://latet.ai) server. Latet finds the personal data
and secrets in a text and replaces each value with a fake, the same fake for the same value every time; it puts the
real values back on the way out. With this node a workflow can mask the texts it sends to a model or a service, and
unmask what comes back.

It needs a Latet server with the applications API (Latet 0.10.0 or later; Latet 0.18.0 or later for Unmask in node
version 2) and an API key's token. A person's computer token is refused.

Documentation: [n8n](https://docs.latet.ai/applications/n8n/) and [the applications API](https://docs.latet.ai/applications/)
in Latet's documentation, also in [Italiano](https://docs.latet.ai/it/applications/n8n/),
[Deutsch](https://docs.latet.ai/de/applications/n8n/), [Français](https://docs.latet.ai/fr/applications/n8n/) and
[Español](https://docs.latet.ai/es/applications/n8n/).

- [Installation](#installation)
- [Credentials](#credentials)
- [Operations](#operations)
- [Unmask in node version 2: fakes that may be left](#unmask-in-node-version-2-fakes-that-may-be-left)
- [What the node writes](#what-the-node-writes)
- [Positions are Unicode code points](#positions-are-unicode-code-points)
- [Errors](#errors)
- [Development](#development)

## Installation

In n8n: **Settings > Community Nodes > Install**, and enter `@latet-ai/n8n-nodes-latet`. See n8n's
[installation guide](https://docs.n8n.io/integrations/community-nodes/installation/). This version of the node was
tested with n8n 3.4.4.

## Credentials

The **Latet API** credentials hold:

- **Server URL**: the address of your Latet server, such as `https://latet.example.com`.
- **Token**: an API key's token (`latet_key_...`), which the server's administrator makes with
  `latet server keys add` or `latet server keys add-token`.

The node sends the token in the `Authorization: Bearer <token>` header of each call. Use an `https://` address: over
`http://` the token and the texts travel in clear.

n8n tests the credentials with a scan of one word (`POST <server>/_latet/apps/v1/scan` with `{"texts": ["latet"]}`),
which keeps nothing. That test needs the `scan` permission (or `mask`, which brings it): a token that may only unmask
or forget fails it, and still works in the node.

### The permissions a token needs

| Operation | Permission |
| --- | --- |
| Scan | `scan`, or `mask` |
| Mask | `mask` |
| Unmask | `unmask` |
| Forget | `forget`, which is never implied: a token without permissions of its own (an API key's first token) cannot forget |

The administrator chooses them when making a token, for example `latet server keys add-token shop n8n --mask --unmask`,
with `--forget` for Forget. Give a workflow the permissions it uses and no more: a token that may unmask restores every value of the key's vault.

## Operations

Each operation reads a text from a field of each item (**Text Field**, `text` by default) and sends the items to the
server in calls of at most 1,000 texts (**Batch Size** in the options lowers it). 2,500 items make 3 calls. An Unmask
of node version 2 sends 100 at a time unless Batch Size is set (its Batch Size option shows 100): Latet checks the
texts of one call within one budget, each text and its Masked Text counted together, and answers those past it as not
checked, so they go to Needs Review. With Latet 0.18.0, a call of 1,000 ordinary replies (about 115 words, with an
amount, a date, a reference and an IBAN each), each with its Masked Text (instructions, the same for every item or
each item's own, then a customer's message as long as the reply), is checked whole, so the default of 100 leaves
room. Longer or more varied texts and prompts give fewer: lower Batch Size when items come back not checked.

- **Scan**: where the values are in each text, by type. Nothing is kept: the server's vault learns nothing.
- **Mask**: each text with fakes in place of its values. The same value gets the same fake in every call of the same
  API key, so a model can still tell that two texts name the same person.
- **Unmask**: each text with the real value in place of every fake of the key's vault, whichever call made it. The
  server writes each unmask in its administration log. In node version 2 it also says where a fake may be left in the
  restored text ([below](#unmask-in-node-version-2-fakes-that-may-be-left)).
- **Forget**: takes values out of the key's vault for good. Each item's **Value Field** (`value` by default) holds one
  value, written exactly as it was masked. A later mask of the same value gives it a new fake, and the old fake is
  restored no more. The answer counts the values the vault knew and those it did not, so a token that may forget
  learns whether a value was in the vault. The server writes each forget in its administration log. An address at a
  company's domain (`mario.rossi@acme.it`) keeps the domain as a value of its own: forgetting the address leaves the
  domain, so the domain part of the old fake still unmasks to `acme.it`; forget `acme.it` too if it should go
  ([forgetting values](https://docs.latet.ai/applications/forget/)).

**Kind** (Scan and Mask) says what the texts are: **Prose**, text people wrote (messages, documents), or **Data**
(logs, records, a program's output). Latet reads them differently. Items of different kinds go in different calls.

Within one call the texts are masked together: a value that a later text of the call teaches the server is masked in
the earlier texts too.

Do not give an AI agent the Unmask operation as a tool: it would hand the model the very values masking keeps from it.

## Unmask in node version 2: fakes that may be left

A model does not always write a fake back as it was given: it may regroup an IBAN, drop a phone number's country code,
or call a person by the first name alone. Latet 0.18.0 and later restore such a fake where that is safe, and report
the places where a fake may still be left. Node version 2 reads that report. A Latet node added to a workflow with
version 1.1.0 of this package or later is version 2; a node added before keeps version 1, which works as it did in
1.0.0 but for the fix of Continue On Fail (one output, no Masked Text, nothing read of the report). Scan, Mask and
Forget are the same in both versions, with one output.

Latet checks an unmask only when the call asks for it: an Unmask of version 2 always does (`check: true`), version 1
never. A Latet administrator can have every unmask of an API key checked (`latet server keys check-every-unmask`): a
node of version 1 using that key then gets most IBANs and card numbers back from another layout too, as an unmask
without a masked text does, while a phone number in another layout or a first name alone stays the fake; and it
still reads nothing of the report.

- **Masked Text** (below Text Field): the masked text the model was given for the item, as an expression that reads
  it from the node that masked it, such as `{{ $('Latet Mask').item.json.text }}`. With it, Latet also restores the
  fakes of that text the model rewrote (a first name alone, a phone number without its country code), checks for the
  others (the last digits of a card, a name with other accents, a city by its name in another language), and does not
  report the words that text holds in clear, such as the agent's own name in its instructions. Left empty, nothing is
  sent for it, and more items go to Needs Review. Filled, but giving no text for an item (nothing, or something other
  than a string), it is sent as an empty text, so that a broken expression shows as `shownMismatch` wherever the
  answer holds a fake, instead of leaving these checks out. Take it from the same item, with the paired-item
  expression above (`.item`): another item's masked text is flagged only where the answer holds a whole fake, and an
  answer that names the customer by the first name alone would get another customer's real first name back. So the
  node refuses a Masked Text expression that reads another node's items by their place: with `.first()`, `.last()`,
  any `.all(` (`$('Latet Mask').all()[$itemIndex]` is the Mask node's item at this node's index, which a Filter, an If
  or a failed item between the two moves), `.itemMatching(` of another index, or `$node["Latet Mask"].json`, a method
  read as `['first']` too and a node name with a parenthesis included; this node's own input with `.first()`,
  `.last()` or `.all()` other than `$input.all()[$itemIndex]`; or `$items(`. The node stops with an error that says to
  read it with `.item` or `.itemMatching($itemIndex)`, or to turn on **One Masked Text for All Items**, quoting
  neither the expression nor a text (with Continue On Fail every item gets that `error`, on Needs Review). n8n's own
  `.first()` and `.last()` of a list or a text of the item (`$('Latet Mask').item.json.parts.first()`),
  `.itemMatching($itemIndex)` and `$input.all()[$itemIndex]` read the item's own and are not refused. This check reads
  the expression's words, so it cannot see every way of reading another item; the next rule catches the rest. When
  two or more items of the run, in one call or in several, have different texts and the very same Masked Text, all
  of them go to Needs Review with
  `sharedMaskedText` set, each text sent with no masked text (`null`), so that nothing of another item is in its
  scope: its whole fakes are restored from the vault, and a first name or a surname alone stays a fake and is
  reported `name-part`. Items of one text and one Masked Text (the same answer twice), and an item whose Masked Text
  no other item has, are not touched by it. The run is one execution of the workflow: a Loop Over Items of one item
  at a time, or a webhook that starts an execution for each message, gives this rule one item at a time, and it sees
  nothing shared.
- **One Masked Text for All Items** (in the options, off by default): turn it on when every item was given the same
  masked text, such as a shared prompt read with `.first()`, or an answer split into items. The node then takes a
  Masked Text that reads another item, and does not send the items that share one to Needs Review. Latet then
  restores a person's first name or surname alone in every item if that masked text names the person: with
  **A Name Used Alone** set to review, those items are checked by a person.
- **A Name Used Alone** (in the options): Latet restores a part of a person's name alone (`Dear Luca,` for Luca
  Rossi) only for the persons the item's Masked Text names, and `restoredParts` counts each such place. **Restore**,
  the default, lets the item go on; **Send to Needs Review** makes such an item one where a fake may be left, which
  **If a Fake May Be Left** then sends to Needs Review, marks or stops on.
- **Two outputs**, **Restored** and **Needs Review**. An item goes to Needs Review when a fake may be left in its
  restored text (`unrestored` is not empty), when its text holds a fake that its Masked Text does not
  (`shownMismatch`), when its Masked Text is also that of an item with another text (`sharedMaskedText`), or, with
  A Name Used Alone set to review, when a part of a name came back alone (`restoredParts` above 0). With Continue On
  Fail, an item that failed goes to Needs Review too, with `error` alone: one whose call the server refused, one
  whose Masked Text, text field or options n8n could not read (an expression whose node did not run, or whose item
  n8n cannot pair with this one), or every item when the credentials or the options could not be read, or when the
  Masked Text reads another item. No item goes to Restored unless the server checked its text.
- **If a Fake May Be Left** (in the options): **Send to Needs Review**, the default; **Mark the Item**, one output,
  every item going on with the fields below, except an item that failed under Continue On Fail, which goes on with
  `error` alone, so a filter that reads `unrestored`, `shownMismatch` and `sharedMaskedText` must check `error` too;
  or **Stop the Workflow**, an error that names the item's index and counts what may be left by reason, never
  quoting a text (with Continue On Fail the item gets `error` alone and the others go on).
- **Fields**, beside `restored`: `restoredParts`, how many times a part of a person's name (a first name, a surname,
  an initial with its surname) came back alone, each place counted, `null` from a server that does not count them
  (with A Name Used Alone set to review, such an item goes as one where a fake may be left); `unrestored`,
  `[{type, class, start, end, reason}]`, the places of the restored text where a fake may be left (empty when nothing
  was found and the whole text was checked); `shownMismatch`, `true` when the text holds a whole fake that its Masked
  Text does not (another item's masked text, the text in clear, an empty text), else `false`; and
  `sharedMaskedText`, `true` when another item of the run with another text has the same Masked Text, else `false`.
  A place's `type` and `class` are those of the value the fake may stand for, empty where none is known.

| Reason | What it means |
| --- | --- |
| `ambiguous` | A fake in another layout that is not restored, as it may be another value's or no fake at all (a phone number without its country code and no Masked Text, a number two values share). |
| `name-part` | A word that is part of a person's fake, not restored. With Masked Text, a word that text holds in clear is not reported. |
| `digits` | The last digits of a fake of the Masked Text, the rest of it absent (a card ending in 4821). |
| `number` | A number of four digits or more of a document or a table the Masked Text holds (Latet's strict data mode), written rounded or cut (`9,975` or `9974` for `9974.76`), not restored. The same number in another layout (`9.974,76`) comes back. |
| `accents` | A word of a fake of the Masked Text written with other accents or none. |
| `translated` | A city of the Masked Text written by its name in another language. |
| `not-checked` | The text, or its Masked Text, could not be read whole: the place spans the whole text. A text past what Latet checks in one call is one (lower **Batch Size**), and so is a very long one (send it in a call of its own). |

Without Masked Text, only `ambiguous`, `name-part` and `not-checked` are reported.

An Unmask of node version 2 against a server before Latet 0.18.0, which does not report what may be left, fails with
an error that says so instead of passing its items on as checked: upgrade the server, or use a node of version 1.

## What the node writes

Each output item is its input item with the results added (its binary data kept):

| Operation | Fields |
| --- | --- |
| Scan | `findings`: `[{type, class, start, end}]`, where the values are in the text; `counts`: `{TYPE: n}` |
| Mask | the masked text in the text field; `replacements`: `[{type, class, start, end}]`, where the fakes are in the masked text; `counts` |
| Unmask | the restored text in the text field; `restored`: how many values were put back; in node version 2, `restoredParts`, `unrestored`, `shownMismatch` and `sharedMaskedText` too |
| Forget | one item for the whole run: `{forgotten, unknown}` |

- **Output Field** (Mask and Unmask, in the options) writes the text to another field and leaves the text field as it
  was.
- In node version 2, a Text Field or an Output Field named like a field the result writes is refused before any call,
  as the result would overwrite the text there: `findings` and `counts` for Scan; `replacements`, `counts`, `blocked`
  and `degraded` for Mask; `restored`, `restoredParts`, `unrestored`, `shownMismatch` and `sharedMaskedText` for
  Unmask. Node version 1 writes its result over such a field, and the text in it is lost: `findings` and `counts` for
  Scan, `replacements`, `counts`, `blocked` and `degraded` for Mask, `restored` for Unmask.
- A text the server does not answer (its local reviewer stopped it, or its guard against dumps withheld it) has
  `blocked`, the server's reason, which names no value, and `null` in place of its text, so that the text in clear
  goes no further.
- `degraded` (Mask) names what ran weaker on the call, when something did: a detector that could not read a text, or
  `llm-review`.
- `type` is the value's type (`EMAIL`, `PHONE`, `IBAN`, a secret's rule...) and `class` the family of what found it
  (`secret`, `custom`, `identity`, `pii`, `ner`, `llm`, `struct`).

## Positions are Unicode code points

`start` and `end` count Unicode code points (`end` not included), as Python does, not the UTF-16 units of a JavaScript
string index. They differ in a text with characters beyond the Basic Multilingual Plane, such as most emoji: in
`Write to 👩‍💻 mario.rossi@acme.it` the address starts at 13 in code points and at 15 in JavaScript. In a Code node:

```js
const value = Array.from(text).slice(start, end).join('');
```

## Errors

A call the server refuses is an error with the server's words and its HTTP status; the words never quote a text, and
the error never holds the token. With **Continue On Fail** (the node's **On Error** setting), the items of a refused
call get `error` and no text, and the other calls go on; an item with no text in its field, or with a parameter n8n
could not read (an expression whose node did not run, or whose item n8n cannot pair with this one), gets `error`
alone, and every item does when the operation, the options or the credentials could not be read. In every operation
and both node versions, the node lets no error out under Continue On Fail, as n8n would then pass on the items the
node received, a Mask's texts in clear toward the model: version 1.0.0 of this package let it happen, and 1.1.0 fixes
version 1 too. With **On Error** set to *Continue (using error output)*, n8n itself puts each item with `error` on
the Error output together with the item the node received, a Mask's text in clear or an Unmask's answer unchecked:
that branch must reach neither the model nor a customer.

| Status | Meaning | What to do |
| --- | --- | --- |
| 401 | The server does not know the token. | Check the credentials. |
| 403 | The token lacks the operation's permission. | Use a token with it. |
| 413, 422 | The call is too large for the server. | Lower **Batch Size**. |
| 429, 503 | Too many calls, or a store of the server did not answer (for Unmask: the administration log did not take it, nothing was restored). | Wait and try again: the node's **Retry On Fail** setting does it. |
| 507 | Mask: the key's vault is full. Nothing was masked. | The administrator raises its limit (`latet server keys limit`). |

An Unmask of node version 2 also fails against a server before Latet 0.18.0, on a Masked Text expression that reads
another item (unless One Masked Text for All Items is on), and with **Stop the Workflow** on an item where a fake may
be left. Every operation fails on a parameter or a setting n8n could not read, in words of the
node's own (`Item 1: its Text Field could not be read`, `The Latet API credentials could not be read`), never in
n8n's own words for an expression, which may quote a text; and an item with no text in its field names the field only
when it is typed, as an expression may give the text itself. None of these errors quotes a text.

The [applications API reference](https://docs.latet.ai/reference/apps-api/) has the whole contract.

## Development

```bash
npm ci
npm run lint
npm run build
npm test
```

`npm test` builds the package and runs the tests in `test/` with Node's test runner against `dist/`. `npm run dev`
starts n8n with the node loaded.

This package was built from [n8n-io/n8n-nodes-starter](https://github.com/n8n-io/n8n-nodes-starter) (MIT,
copyright 2022 n8n).

## License

[MIT](LICENSE.md)
