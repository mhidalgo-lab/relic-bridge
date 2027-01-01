---
"relic-bridge": patch
---

**Security:** a member can no longer move one of their grants back to the project's default New Relic key once the grant
has a key of its own. Before, a member could undo an administrator's choice of a narrower key and reach more of the
project's accounts. Members can still switch a grant to one of their own keys; to return to the project default, ask an
administrator for a new grant. Only servers with more than one user are affected.
