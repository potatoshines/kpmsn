# Recorded agent runs

`KP-xxxxxx.json` is a member's main run ("Member's sample"); `KP-xxxxxx--<name>.json` files are named
variants (eval cases, positive and negative tests). Create them from the admin console (Admin, Live agent,
Play to the end, Save as, Save this run) and commit them. The **Transcript** list and the public
**Recording** button replay these files; nothing is sent to the agent.

`index.json` is generated (`npm run runs:index`, `npm start`, the Pages deploy, and direct saves from the
admin console). Do not edit it by hand. Format and rules: see "Recording a run" in the top-level README.
Fictional data only.
