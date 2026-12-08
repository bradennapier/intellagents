# Initial prompt

Date: 2026-12-08

## Request

> we added in a recent update these ai providers and features that use them... like hook analysis, project summary, sesion summary etc... but
>
> 1. we should have a button that allows user to test and we should do a quick test to make sure the model responds and it will work
> 2. we do need some sort of logging ourselves so we need to add a page to show for example to track ai calls made by these features (including Ask) , to know when they were done and where , etc ...
> 3. i noticed in the hooks section a single session lists the same random hooks many times even though its just one hhook (claude security for example) -- we should only list a hook once per session unless it has diff behavior
> 4. theres no way to analyze a hook that hasnt been analyzed yet using the configured hook analysis model the user has... once they configure it they should be able to ...
> 5. the summaries , the session summaries, all need to use /asd-ste100 and simple plain english and rich markdown formatting , bulleted key pooints, and keep it short so key points with sub-bullets when necessary...
>
> - Streamdown is used so ai can be told it can use github markdown and such and if needed it can use emoji-prefixed <details> disclosures but should keep summaries short and easy for anyone to understand quickly (even a person without being aware of the lingo or w/e - simple plain english ste100 that any one would quickly get the gist

## Addendum 2026-12-08

> also i dont think we are rendering the project summaries anywhere? or maybe we just are not running them for projects after configuring the ai feature?
>
> - we should provide some sort of feature in the settings for this that checks if any projects need summaries and asks users if they want to summarize them now
> - session summaries are not automatic so thats diff
> - hooks should be on demand and should only need to run once per hook (so 10000 sessions might use the same hook 1,000,000 times but they need only 1 summary for that hook then!)

## Addendum 2026-12-08 (2)

> i think each project should have a whole page about the project really... like projects list --> project page and the project page would have stats, session info, settings/config form , etc

## Answers 2026-12-08

- When should a hook analysis run? On demand only. Remove the 10-minute hook job and the per-project hook switch. Each hook card gets an Analyze button. Settings lists the hooks with no analysis and offers to analyze them now.
- Which hooks count as one hook? Same event and script: one analysis for each agent, event, command and script content. Other matchers and plugin copies with the same script share it. A changed script gets a new analysis.
- What should the AI call log keep? Facts only, 90 days: feature, model, provider, what started the call, the session, project or hook, start time, duration, status, error text and token counts. No prompt or reply text.

## Addendum 2026-12-08 (3)

> also lets make the hooks list more stylish and easy to read right now it just feels like a wall of text and its not clear what hooks are what etc ... it should use /modern-web-guidance and ui best practices to display the user a ui that is easy to follow and visually appealing

The owner attached a screenshot of the session Hooks tab. [removed: private] The screenshot showed local paths. In short: each hook card stacks the event and matcher badges, the command, the run counts of this session and of all sessions, the source file, the analysis text in two columns, the model line with "Analyze again", and the script path. Every part has the same visual weight.

## Addendum 2026-12-08 (4)

A side note told the owner that the open-source job writes session titles every 10 minutes once a model is chosen, and session summaries when the summary setting is on. The owner answered:

> They better only be doing this when no title exists and/or not on every session every time !
>
> We also need to have a queue for ai calls that are done along with showing the ai call history we can also show what is queued and what is running etc

## Addendum 2026-12-08 (5)

> we only want to even build a session summary at all if the user asks for it...

## Addendum 2026-12-08 (6)

> yeah every session is just duplicating hooks non stop... we only need a hook to be listed once for a session - if it runs from multiple triggers like "PostToolUse PowerShell" then "postToolUse Edit" then those should just be aggregated into one hook listing ...
>
> and the cards are hard to read... make them WAY nicer visually and make it more obvious by indicating what the hook source is (plugin name, etc), and the styling needs to better visually lay out the content and make use of best ui practices for text sizing - this is so bad so bad

The owner pasted the text of 2 cards from the Hooks tab. [removed: private] The cards showed local paths. In short: both cards were the same PostToolUse hook of the `security-guidance` plugin, with the same command and script, and the matcher PowerShell. They had different analyses, because the collector gave them 2 versions (2 matcher rules). Each card repeated the run counts, the plugin source, the analysis and the script path.

## Addendum 2026-12-08 (7)

> Also the "Ask for a summary" should not open the ask agent chat anymore if they configured the ai feature it willl just use their configured agent to get the summary ... once the summary is there it should render with Streamdown so agent can use rich asd-ste100 text , details disclosures, etc but also should show when the summary was made ... if there has been new session activity since summary was made then a button should let user refresh the summary if they want and that way its also clear the summary could be stale

## Addendum 2026-12-08 (8)

> for hooks we should also do a nice ux around grouping the hooks into collapsible sections so that like
>
> each hook is grouped by the hook type then then potentially further so that browsing the hooks doesnt feel so useless and hard to understand !
