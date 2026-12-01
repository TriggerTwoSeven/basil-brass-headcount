# Workflow and state machine

Guest phases: `AWAITING` --reply yes--> `YES`; --no--> `NO`; --stop emailing--> `OPT_OUT` (terminal); --unclear--> `CLARIFYING` (one email) --unclear again--> `UNCLEAR_FINAL`; `CLARIFYING`/`UNCLEAR_FINAL` --clear yes/no--> `YES`/`NO`. `YES`<->`NO` allowed until close (latest wins). Auto-replies are ignored.
Reported status (computed at close from phases + allocation): ATTENDING (seats = 1 + plus-ones), WAITLISTED (YES but party did not fit), DECLINED (NO or OPT_OUT), NO_REPLY (AWAITING/CLARIFYING/UNCLEAR_FINAL).

Timeline: upload -> validate -> invitations (t0) -> reminders at t0+gap and (>= one gap later) while still AWAITING, max 2, none at/after close -> window closes at t0+window -> in one atomic step: allocate, snapshot, queue escalations (host), `Final headcount` (host), waitlist notices (guests) -> later replies stored but ignored.
