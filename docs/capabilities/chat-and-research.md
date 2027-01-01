# Chat and research

YAAWC turns a message into a streamed assistant response. The agent can gather sources, call tools, and cite returned documents. Start from `/` for a new conversation, or open an existing conversation from `/history`.

## Choose a focus mode

The composer has three focus modes. The Web Search mode is labelled **All** in the current composer.

| Mode                                 | What it is for                                                                      | Main retrieval scope                                                                                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Web Search** (`webSearch`)         | Research current information across the internet                                    | Web, URL, image, PDF, video-transcript, video-comment, deep-research, chart, artifact, history, skill, and other configured tools           |
| **Chat** (`chat`)                    | Conversation, drafting, explanation, and creative work without web or file research | Conversational tools such as history lookup, skills, interactive questions, charts, code when enabled, and image generation when configured |
| **Local Research** (`localResearch`) | Ask questions about attached documents with citations                               | File search plus core interaction, chart, artifact, and configured image-generation tools; no web search                                    |

Web Search can also use attached chat documents when files are supplied. A workspace adds its own file and workspace tools; see [Files and workspaces](./files-and-workspaces.md).

## Compose a message

1. Choose a focus mode and, if needed, a model preset or individual Chat and System models.
2. Optionally attach PDF, DOCX, or TXT documents. Image attachments and clipboard image paste require a vision-capable Chat model.
3. Select persona prompts to control response tone, formatting, and citation style. In Web Search and Local Research, select one research methodology when you want to change the investigation process.
4. Use the personalization controls only when saved location or profile context should affect the response. Private sessions omit these controls.
5. Submit with Enter. Use Shift+Enter for a newline. Press `/` when the composer is not focused to focus it.

The System model performs internal work such as retrieval processing and the Chat model writes the answer. If no separate System model is selected, the Chat model is used for both roles. A workspace model override can replace the selections for every chat in that workspace.

The agent is told today's date and your timezone, taken from your browser's clock when you send, so time-sensitive research uses your calendar day. The date stays fixed for the whole turn, including approval resumes and subagents; a steering message that starts a follow-up turn uses the clock from when it was sent. Requests without the browser headers use the server's clock and timezone.

## Follow the live answer

Responses stream into the conversation while the agent works. The answer can show:

- Tool-call cards with the operation, query or detail, and success or failure state.
- Reasoning panels when the model provides reasoning content.
- Todo progress for multi-step work and expandable deep-research or panel activity.
- Citations labelled with the name of their source, and a source list with titles, previews, and processing indicators.
- Images and Videos panels when the resolved search capabilities support them.
- Related suggestions after completion when automatic suggestions are enabled, or after selecting **Load suggestions**.

Web search can be limited to pages from the past day, week, month, or year; the agent chooses this per search, and the tool-call card shows the range. Every built-in search provider supports it: SearXNG applies it only through its engines that support time filtering, Brave uses the page's reported date, and Mojeek its last-modified date.

By default, answers cite the claims a reader is most likely to check, such as figures, dates, quotes, and disputed points, with the citation next to the claim. The Scholarly persona cites every sourced claim, and a custom persona can set its own rules; one that says nothing about citations keeps only the basic default.

A citation is usable only when the corresponding tool returned a source document. Each source keeps one number for the whole response, including when the agent opens a page it first found in search and when findings come from Deep Research or an Agent Panel.

A citation shows its source's site, the file's title for an attached document, or **YAAWC docs** for this documentation. The source list has three groups: **Cited** in the answer, **Read** by the agent but not cited, and **Found in search**, which the agent saw only as search results. The list and the card you see when pointing at a citation also show the source's number, which **Copy response** and exports use in place of the name.

Point at a citation to see its source. Once the answer is complete, the card quotes the passage in the source that most closely matches the cited sentence, and a colored bottom edge marks each citation that has one. The match compares wording only, so it shows where to look and does not prove the claim. The card shows the source's usual preview instead when no passage is close enough, when the response was stopped or failed, when the content was written by a model (such as an image analysis), or when the original page is no longer in the server's page cache. **Quote sources on citations** in **Settings → Automation** hides the quotes and the edge for the whole instance. They are still saved with each answer, so turning it back on shows them again.

Search snippets may be followed by URL retrieval, PDF text extraction, or a YouTube transcript or comments before the final answer is written. A provider error, blocked page, missing transcript, turned-off comments, or empty result can leave a tool without a source.

## View an image full screen

Click an image in a response, an attachment, a tool call, or an image or video result to open it full screen. Drag to pan; scroll, pinch, or double-click to zoom. The controls give a readout of the image's size as a percentage of its actual pixels — **100%** is 1:1 — zoom out and zoom in, and a toggle between **1:1** (actual pixels) and **Fit**; zooming continues past **1:1** up to four times actual size. They are hidden on a video and when the image already fits. The on-screen arrows and the arrow keys move between the images of that message or result list. Clicking the image takes it to actual size, from below or from above, and does nothing when it is already there. A click that only ends a drag or pan, and the second click of a double-click, act as neither. The close button, Escape, and a click on the area around the image are the only ways to close the viewer. The viewer has no download action.

## Mathematical notation

Formula rendering is always on for visible Markdown in shared chat surfaces, including historical content and nested Agent Panel and deep-research responses. It is not applied to capability-document pages.

Use KaTeX formulas with these delimiters:

- Inline: `$...$` or `\(...\)`
- Display: `$$...$$` or `\[...\]`

Display formulas are kept inside the content width and scroll horizontally when necessary. Inline and display formulas inherit the current theme's text color. KaTeX is bundled with the application, so rendering works offline and does not require a provider or network request.

Formula parsing is limited to visible Markdown text. Inline and fenced code, widget payloads, HTML tags and attributes, and link or image destinations remain literal; visible link labels, lists, tables, and blockquotes can contain formulas. Incomplete, malformed, unsupported, or unsafe formulas remain visible as their original source instead of showing a rendering error.

Rendering is display-only. The original Markdown and LaTeX remain the source for persistence, copying, Markdown/PDF export, search, rewriting, and text-to-speech. There is no formula setting or composer preview.

## Control a conversation

- Stop an in-progress run from the composer.
- Steer a running agent by typing into the composer while it works. See [Steer a running agent](#steer-a-running-agent).
- Edit a user message to rebuild the conversation from that turn onward. Later messages and turn-scoped generated history are discarded.
- Delete one of your own messages to remove it and everything after it, without rebuilding. The confirmation lists the messages, artifacts, and generated images that go with them — chat-scoped history is deleted, workspace-owned artifacts are kept. There is no undo. The opening message has no delete action, and deletion is unavailable while a run is active: delete the conversation or stop the run instead.
- Rename a conversation from its title. Automatic titles can be disabled in Settings.
- Rewrite an assistant answer, copy the response with its citations, or read it aloud.
- Export a conversation as Markdown or PDF from the chat header.
- Use the context indicator to compact a long conversation into a summary. Compaction is unavailable while a run is active and requires enough completed messages to summarize.

With notifications enabled, a run that completes or fails while you are away lands in the notification center — and shows as a desktop notification while no YAAWC window is focused — and clicking it opens the chat; a run you stop yourself does not notify. A run paused for your approval lands there too, until you answer it or stop the run. See [Notifications](./notifications.md).

## Steer a running agent

While the agent works, a message sent from the composer redirects it instead of starting a new turn. Steers are text only and support `/skill` and `@artifact` autocomplete; attached images wait for the next regular message.

- A steer shows as **Queued** above the composer until the agent receives it. Remove a queued steer to take it back.
- The agent receives queued steers once its in-flight tool calls finish, before its next model call. Each received steer appears inside the answer at the point the agent received it, and stays part of the conversation for later turns.
- If the agent is already writing its final answer, no later model call remains to receive the steer. When the answer completes, the queued steers are sent together as the next message, using the same models and settings as the run. Until that message starts, you can keep steering (new steers join it) or remove steers; removing them all sends nothing.
- Stopping the run, or a run that fails, returns queued steers to the composer. Stopping after the answer completes but before the next message starts keeps the answer and returns the steers; stopping once that message has started stops it like any run.
- A steer that arrives after the agent has finished with nothing queued is not queued; it returns to the composer so you can send it as a new message.
- A run waiting for your approval keeps steers queued and delivers them after it resumes. If the server restarts, or the run sits unwatched for 30 minutes, while it waits, those queued steers are lost and the resumed run can no longer be steered.
- Agent Panel runs cannot be steered; the composer does not offer steering for them. Deep-research subagents are not steered directly; the main agent receives the steer after they return.

## Search from a browser

YAAWC publishes an OpenSearch descriptor at `/api/opensearch`. A browser search-engine entry can send `?q=` requests to the home route, which starts a chat using the saved default search model. If that model is unavailable, the query is left in the composer and your previous Chat model is selected again. Autocomplete is provided by the resolved search provider when that capability is available.

## Prerequisites and limits

- Chat and System models must resolve before a run can start. A selected model may disappear when a provider changes or becomes unavailable.
- Web, image, video, and autocomplete features depend on the selected primary and fallback search providers. Private chats may use a different primary search provider.
- File research needs an embedding model and processable attached content. See [Files and workspaces](./files-and-workspaces.md) for document formats and indexing behavior.
- Agent Panel mode is available only in Web Search and Local Research and needs two to four usable executor models. See [Agent capabilities](./agent-capabilities.md).
- Firefox AI prompts that match the page-selection format are handled conversationally with external and action tools disabled for that turn. The local capability-documentation lookup remains available when a YAAWC claim must be verified.

## If a run does not work

A missing model or encryption passphrase is reported before the run starts. Search providers can return no results or fail to provide a particular capability; the UI reflects unavailable image or video panels rather than inventing results. A URL that cannot be fetched, a PDF without extractable text, or a video without a usable transcript cannot be cited. If a run is stopped, cancelled, interrupted for user input, or disconnected, open it again from History to see its persisted state.

A message the server does not accept creates no chat and changes no thread: your text, images, and attached page return to the composer. A rejected edit or regenerate leaves the thread as it was, and an edit's new text returns to the composer. An expired page attachment has to be attached again. If sending fails after the server saved the message, the chat opens with what was saved.

For data boundaries, external services, private sessions, and deletion behavior, see [Privacy and data](./privacy-and-data.md). For provider setup, see [Models and providers](./models-and-providers.md).
