# LearnHarness plugin API wishlist

What Rederive would like from the plugin API, most useful first. Checked against the
0.9.2 authoring skill and SDK types.

## 1. Write into the message box

**Want:** put text in a chat's message box for the learner to read, edit and send. Sending
it for them isn't needed. For example, `setDraft(surfaceTarget, text)`, perhaps only when
the box is empty.

**Now:** `view.composer.text` is read-only, and nothing posts a message or starts a turn.

**What it would allow:**
- **Rederive this repo:** the button could fill in the first message. Today the dialog
  tells the learner to "send any message", and a submission interceptor adds a note in
  front of it.
- **Why is it like this?:** a selection action that quotes the selected tutor text in the
  message box, so the tutor can offer to work out that decision with the learner. We left
  this out of 0.4.0 because of this gap.

## 2. Plugin instructions and tools in Side Questions

**Want:** a way for a plugin to add instructions, and ideally tools, to Side Questions.

**Now:** `registerInstructions` and `registerTools` accept only `prober`, `teacher` and
`practice`. Tested in 0.9.2 with a plugin that adds a marker to all three: the main chat's
request had its instructions and tool, the Side Question's had neither (no tools at all).

The Side Question prompt already refuses to solve a question that is still open, which
helps. The gap is after an answer: our learner often gets a card wrong and keeps working on
the same design problem. That card counts as answered, so a Side Question may explain the
solution, and the plugin can't say the problem is still open. A way to mark it open would
be enough.

## 3. Submit a card while dictating into an empty box

**Want:** Submit works while a recording is running, even if nothing is typed yet, as the
Start session box does.

**Now:** on an `ask_user_question` card without options, Submit (and Enter) does nothing
until some text is typed or the recording is stopped. Tested in 0.9.2 with a custom
transcription server. With text typed or an option picked, Submit finishes the recording
and includes the words.

## 4. Instructions for one chat

**Want:** `registerInstructions` with a function that gets the chat ID and agent, as
`registerTools` already does.

**Now:** instructions are the same in every chat, so the text has to say when it applies.
We put per-chat rules in a tool's description instead.

## 5. App version and install source at runtime

**Want:** the running LearnHarness version, and whether the plugin was installed from the
catalog or by hand, on the plugin context.

**Now:** the plugin context has neither. Our notice about moving to catalog updates has to
say "If the settings page says Installed manually…" to everyone.

## 6. Attached folders in the session view

**Want:** a list of the files and folders attached to the unsent message.

**Now:** the view has only `composer.text`, with no attachment list. The start dialog opens empty instead.

## 7. Cancel a `ctx.call`

**Want:** an optional `AbortSignal` on `ctx.call`, passed to the backend handler.

**Now:** there is no signal, so we have a second operation just to cancel a slow clone when
its dialog closes.
