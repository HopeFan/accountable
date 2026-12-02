# Independent review

## Important

- **The signed-in person's name is trusted as part of the system prompt.** [loop.py](/Users/erfanhesami/projects/accountable/backend/accountable/copilot/loop.py:105) passes the `/me` name directly to [prompt.py](/Users/erfanhesami/projects/accountable/backend/accountable/copilot/prompt.py:12), where it is interpolated into the system instructions. A user-controlled profile name can contain prompt instructions, so the model may treat that text as authoritative and ignore the Copilot's rules. This bypasses Z14's requirement to treat stored text as data; the tests cover hostile record text but not a hostile profile name. Keep the name out of the instruction text or pass it as untrusted data, and add a test using an instruction-like profile name.
