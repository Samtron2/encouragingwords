# Reliable "add people from my phone's contacts"

## What I checked first
- The live site (sendencouragingwords.com) serves a bundle containing the Nov 20 chooser ("Use these") and the "Importing…" label, so the client's phone is being sent the Nov 20 code.
- The live page and sw.js are both served with `no-cache`.
- PeopleScreen, MessageComposer and contactPicker.ts read in full around every save path below.

## Corrections and additions to your findings
1. Correct. One more effect: when a picked contact has no name, the form still needs typing, so the one-step save has to handle that case.
2. Correct, plus two things. If two rows match, `maybeSingle()` returns an error. That error is ignored, so a duplicate gets inserted. And if a save throws, `addingContact` never resets, so the button stays on "Saving…".
3. Correct. It also skips `isLikelyValidEmail`, so a bad email gets saved during bulk import but is rejected in the Add form.
4. Correct for the People screen. The composer's picker button also hides silently. I'll leave the composer alone because you asked me not to change its layout (see Optional).
5. Part of this is wrong. The generic toast isn't only a wording problem: `pickContact()` throws away the original error and throws a new `Error("Couldn't open your contacts.")`. The page never sees the real error name, so `contactPicker.ts` must keep it.
6. See "Answer on point 6". Stale code is very unlikely to be the cause.
- Nov 18 report: before Nov 20, our chooser's button read "Add {name}", not "Done". Chrome's own picker is the screen that ends in a Done-style button. So "nothing happens" may have been our chooser with its button off screen, or the Add form filling in without saving. I can't tell which from here. The one-step save fixes both.
- Composer: picking someone there doesn't save them. They're saved at send time inside `handleSend`, which also matches duplicates exactly and ignores errors. That counts as sending, so it stays out of scope (see Optional).

## Answer on point 6
An installed Android app can't keep running pre-Nov-20 code while it's online:
- Page loads go to the network first, and the page is served `no-cache`. So every online launch gets the current page, and that page points to the current hashed JS file names. Cache-first only returns a JS file with exactly the same hashed name, which is safe.
- No `skipWaiting` only delays a new service worker script. It doesn't affect app code. sw.js hasn't changed since Oct 22, so no new worker is waiting anyway.
- The one gap: if the network fails while the app is launching, the worker falls back to its cached "/". That copy can be older, and its old JS is still cached, so a launch with no signal can briefly show old code. The next online launch fixes it.
- Uninstalling and reinstalling the home-screen app on Android doesn't clear Chrome's stored data for the site. The reinstalls didn't reset anything, and they didn't need to.
- No change to sw.js is planned.

## Files and changes

### `src/lib/contactPicker.ts`
- Export `phoneKey` and add an exported `emailKey` (trim plus lowercase). These are the single shared matching rules.
- Add `findExistingRecipient(rows, { email, phone })`: match on email key first, then phone key. It returns the first match, so two matching rows never cause an error.
- Add `pickContacts()` for the bulk picker (`multiple: true`). It returns the same normalized `{ name, emails, phones }` per contact as `pickContact()`.
- Add `firstUsable(picked)`: the first email that passes `isLikelyValidEmail` and the first phone with digits.
- Keep the original error: a cancel still returns null. Other failures throw a `ContactPickerError` that carries the browser's error name (for example `SecurityError`, `InvalidStateError`, `NotSupportedError`).

### `src/components/PeopleScreen.tsx`
- New shared `saveRecipient({ name, email, phone }, existingRows)`:
  - Matches using `findExistingRecipient` against the user's contacts, loaded once with `select("id, email, phone")`. There are about 20 rows. Matching by digits needs no schema change.
  - Checks the error on every select, update and insert, and returns `{ status: "added" | "updated" | "failed" }`.
  - On update, only fills fields that have a value, so picking a contact with no email doesn't erase a saved email. It uses explicit object literals, as the project's database typing rule requires.
- `handleAddContact` uses `saveRecipient`. Success: "{name} saved to People". Failure: "We couldn't save {name}. Nothing was saved. Check your connection and tap Save contact again." The form stays filled, and the button always resets.
- One-step pick (`handleAddPickContact` and the chooser's confirm):
  - After the pick, or after "Use these", it saves right away through `saveRecipient`.
  - On success, it clears the search, closes the form, reloads the list and shows "{name} saved to People". The new person is then visible at the top or in alphabetical position, whichever the list's current order gives.
  - If the pick has no name, or its only email looks incomplete, it fills the form instead of saving and says what to finish ("Add a name, then tap Save contact.").
  - If the phone shared no phone or email for that person, it fills the name and says: "Your phone didn't share a phone number or email for {name}. Type one in, then tap Save contact."
  - The form stays fully editable for typing by hand.
- `handlePhonePicker` uses `pickContacts()` and `firstUsable()`. `importContacts` uses the same matching and reloads the in-memory rows after each insert, so picking the same person twice in one import updates them instead of adding them twice. The existing counts and messages stay as they are.
- `confirmGoogleImport` already checks errors. It gains the shared matching through `importContacts`. The admin-only rule stays.
- Picker error toast: "We couldn't open your contacts ({errorName}). You can type someone in with Add." Bulk import uses the same reason.
- When the picker isn't available, a short muted note replaces the "Choose from contacts" button in the Add form: "Picking from your phone's contacts works in Chrome on Android. You can still type someone in here." Nothing silently disappears there. The header Import button stays hidden on those phones, because the note in the Add form covers it.

### `src/test/contactMatch.test.ts` (new)
One test per rule:
- "(760) 219-5213", "760-219-5213" and "+1 760-219-5213" match each other.
- Different numbers don't match.
- Emails match regardless of case and spaces.
- Email matches are checked before phone matches.
- `firstUsable` skips an incomplete email and a phone with no digits.

### `AGENTS.md`
One rule: contact duplicate matching lives only in `src/lib/contactPicker.ts` (`phoneKey`, `emailKey`, `findExistingRecipient`), because two copies drift.

### Memory
Update the contact management note: picking from the phone saves in one step, and matching compares digits and lowercase email.

## Not changed
Sending, billing, composer layout and send-time saving, merging, editing, deleting, the Google button's admin-only rule, sw.js, the database schema. No migrations.

## How I'll test at 360px (Android size)
- Unit tests above run with Vitest, capped to 2 workers.
- Browser check with Playwright at 360x740, with every network call mocked, so no real users or rows are created:
  - A fake signed-in session, and fake responses for the auth and recipients requests.
  - `navigator.contacts` and `ContactsManager` stubbed per scenario.
- Scenarios:
  1. One contact, one number given in two formats: no chooser, the save request is sent once, the toast reads "{name} saved to People", and the person appears in the list.
  2. Two different numbers: the chooser shows and "Use these" is fully on screen. After tapping it, one save, the toast, and the person in the list.
  3. No email: saves with the phone only. A second run against an existing row with an email checks that the update doesn't clear that email.
  4. Failed save: the recipients insert returns 500. The error toast shows, no "saved" toast appears, the form stays filled and the button returns to "Save contact".
  5. The picker throws `SecurityError`: the toast includes "(SecurityError)".
  6. Picker not available: the note shows in the Add form.
  7. Bulk Import with the same person picked twice: "1 added, 0 updated."
- I'll read the build log after the change. A real Android test still needs the client, or you, on a phone after you publish. The toast reason makes any screenshot he sends useful.

## Optional ideas
- Apply the same digit and email matching and error checks to the composer's save at send time (`handleSend`) and its nudge save, which currently says "Contact updated!" even if the save fails. Both touch sending, so they're held back.
- Show the "not available" note under the composer's contact field too.
- Check the published site's click data for this client's taps on "Choose from contacts" after the fix ships.
