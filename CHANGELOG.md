# Changelog

## 1.1.0 (2026-12-12)

Node version 2, for the unmask of Latet 0.18.0, which restores some of the fakes a model rewrote and reports where a
fake may still be left. A Latet node added from this release on is version 2; a node added before keeps version 1,
which works as in 1.0.0 but for the fix of Continue On Fail below.

- **Masked Text** (Unmask): the masked text the model was given, as an expression that reads it from the same item
  (`.item`), sent with each text so that Latet restores and checks the fakes the model was shown, and does not report
  the words that text holds in clear. Left empty, nothing is sent; an expression that gives nothing for an item sends
  an empty text.
- Two outputs for Unmask, **Restored** and **Needs Review**: an item goes to Needs Review when a fake may be left in
  its text or its text holds a fake that its Masked Text does not; with Continue On Fail, an item that failed goes
  there too, its Masked Text or text field unreadable included (every item, for unreadable credentials or options),
  so that no item goes to Restored unless the server checked it. Scan, Mask and Forget keep one output.
- **If a Fake May Be Left** (in the options): **Send to Needs Review** (the default), **Mark the Item** (one output)
  or **Stop the Workflow** (an error naming the item, never a text).
- The fields `restoredParts` (how many times a part of a person's name came back alone), `unrestored`
  (`[{type, class, start, end, reason}]`, the reason `number` among them), `shownMismatch` and `sharedMaskedText` on
  each unmasked item.
- A Masked Text must be the item's own: an expression that reads another node's items by their place (`.first()`,
  `.last()`, any `.all(`, `.itemMatching(` of another index, `$node["..."].json`), this node's input other than its
  own item (`$input.all()[$itemIndex]`), or `$items(`, is refused with an error that says to read it with `.item` or
  `.itemMatching($itemIndex)`; and items of one execution with different texts and the same Masked Text go to Needs Review
  (`sharedMaskedText`), each text sent with no masked text, as another item's masked text would give one customer's
  first name back in another customer's answer. **One Masked Text for All Items** (in the options, off by default)
  allows both, for a shared prompt or an answer split into items.
- In node version 2, a Text Field or an Output Field named like a field the result writes (`restored`,
  `unrestored`, `restoredParts`, `shownMismatch` and `sharedMaskedText` for Unmask; `replacements`, `counts`,
  `blocked` and `degraded` for Mask; `findings` and `counts` for Scan) is refused
  before any call, with an error that names the parameter and the names it may not use, where version 1 writes the
  result over it and the text is lost.
- **A Name Used Alone** (in the options): **Restore** (the default) or **Send to Needs Review**, for an item whose
  text got a part of a person's name back alone (`restoredParts` above 0).
- An Unmask of version 2 against a server before Latet 0.18.0 fails with an error that says to upgrade the server or
  use version 1, instead of passing its items on as checked.
- An Unmask of version 2 asks Latet for the checks in every call (`check: true`): Latet 0.18.0 checks an unmask only
  when it asks, or when its API key checks every unmask (`latet server keys check-every-unmask`). Version 1 never
  asks: with that setting on its key, it gets most IBANs and card numbers back from another layout too, as an
  unmask without a masked text does (a phone number in another layout or a first name alone stays the fake), and
  reads nothing of the report.
- An Unmask of version 2 sends 100 items a call unless **Batch Size** is set (its Batch Size option shows 100; a
  Batch Size that is set is kept, at most 1,000): Latet checks the texts of one call within one budget, each text
  and its Masked Text counted together, and answers those past it as not checked. With Latet 0.18.0, a call of
  1,000 ordinary replies, each with its prompt as Masked Text, is checked whole, so the default leaves room; longer
  or more varied texts and prompts give fewer. Version 1 and the other operations still send 1,000 when it is not
  set.
- With Continue On Fail, no operation lets an error out of the node, a fix for version 1 too: an error that left it
  made n8n pass on the items the node had received, a Mask's texts in clear toward the model. An item whose parameter
  n8n cannot read (its Text Field, Value Field, Kind, Options or Masked Text: an expression whose node did not run, or
  whose item n8n cannot pair with this one) goes on with `error` alone, and every item does when the operation, the
  options or the credentials cannot be read.
- These errors are in the node's own words, with Continue On Fail or without it (`Item 1: its Text Field could not be
  read`, `The Latet API credentials could not be read`), never n8n's, which may quote what an expression read; and an
  item with no text in its field names the field only when it is typed, as an expression may give the text itself.

## 1.0.0 (2026-10-27)

The first release, for the applications API of Latet 0.10.0.

- Credentials **Latet API**: the server's address and an API key's token, tested with a scan of one word.
- Node **Latet** with four operations on a field of each item: **Scan** (where the values are), **Mask** (fakes in
  place of the values), **Unmask** (the values back in place of the fakes) and **Forget** (values out of the key's
  vault for good), with the kind of the texts (prose or data) for Scan and Mask.
- Calls of at most 1,000 items (**Batch Size** lowers it); **Output Field** writes the text to another field.
- The results on each item: findings, replacements and counts, positions in Unicode code points; a text the server did
  not answer has `blocked` and no text; Forget gives one item with `forgotten` and `unknown`.
- Errors with the server's words and what to do; with Continue On Fail, the items of a failed call get `error` and no
  text.
