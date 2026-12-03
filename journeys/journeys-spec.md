# Customer Insights – Journeys build specification

Real-time journeys, segments and triggers are configured in the Customer Insights – Journeys app.
This file is the build sheet: a marketer or consultant follows it to configure each environment, and
it is the reference for test scripts. Names here are the display names to use.

## 1. Consent and compliance (set once)

- Compliance profile: **Contoso – Default**, purposes **Commercial** (opt-in, double opt-in for EU) and **Transactional**.
- Topics: *Product news*, *Events & webinars*, *Customer onboarding*.
- Brand profile: **Contoso**, from-address `hello@contoso.com`, reply-to the record owner where noted.
- Frequency cap: 3 commercial emails per contact per 7 days. Quiet hours: 20:00–08:00 recipient time.

## 2. Triggers

| Trigger | Type | Audience | Attributes (exact names) | Raised by |
|---|---|---|---|---|
| Lead created | Dataverse – Lead, Create | Lead | — | Platform |
| Sales handoff created | Dataverse – Sales Handoff, Create | Lead (via ctso_leadid) | ctso_sladueon, ownerid | RollupLeadScorePlugin |
| Lead recycled | Custom | Lead | rejectionreason (Text), scoreathandoff (Whole number) | HandoffJourneyTriggerPlugin (C#) |
| Customer onboarding started | Custom | Contact | opportunityname (Text), dealvalue (Decimal) | Opportunity-won flow |
| Engagement captured | Custom | Contact | activitytype (Text), sourcejourney (Text) | *Activate a trigger* tile in J1/J4 |

After marking each custom trigger **Ready to use**, open **Go to code snippet** and copy the
generated action name (`msdynmkt_<name>_<suffix>`):

- *Lead recycled* → environment variable `ctso_TriggerLeadRecycled`
- *Customer onboarding started* → reselect in flow *Opportunity won: start onboarding*
- *Engagement captured* → reselect in flow *Capture journey engagement*

If the snippet shows different parameter names for the custom attributes, update
`HandoffJourneyTriggerPlugin` and the two flows to match.

## 3. Segments

| Id | Name | Audience | Definition |
|---|---|---|---|
| SEG-01 | Nurture leads | Lead | Status = Open AND Lifecycle stage = Nurture AND Email is not empty |
| SEG-02 | Engaged prospects | Contact | Contact → Lead (Parent contact): Engagement score ≥ 30 AND NOT (Contact → Account → Opportunity: Status = Won) AND Account.Industry in {Manufacturing, Retail, Financial Services} |
| SEG-03 | New customers (90 days) | Contact | Contact → Account → Opportunity: Status = Won AND Actual close date in last 90 days |

## 4. Journeys

### J1 Welcome & nurture
- **Start:** trigger *Lead created*. Repeat: once per lead.
- **Exit:** trigger *Sales handoff created* (exit when activated).
- Steps:
  1. Email *Welcome to Contoso* (Commercial, topic Product news), A/B test on subject.
  2. Wait 3 days.
  3. Condition: *Email link clicked* on step 1 within 3 days.
     - Yes → *Activate trigger: Engagement captured* (activitytype = "Email Click", sourcejourney = "J1") → Email *Customer stories*.
     - No → Email *5-minute product tour*.
  4. Wait 7 days → Email *Upcoming webinar* (topic Events & webinars).
- **Goal:** 25% of entrants reach *Sales handoff created* within 60 days.

### J2 MQL fast-track
- **Start:** trigger *Sales handoff created*.
- Steps: Email *A specialist will be in touch* (Transactional, sender = handoff owner) → if SMS consent, SMS reminder after 4 h → Wait until `ctso_sladueon` → Condition on handoff status: still Pending → Email *Book a time that suits you* with owner's booking link.
- **Exit:** when the lead's handoff status ≠ Pending.

### J3 Recycle & re-engage
- **Start:** trigger *Lead recycled*.
- Branch on `rejectionreason`:
  - *Bad timing* → wait 90 days → Email *Is now a better time?*
  - *Not a fit* → add to newsletter only (no further steps).
  - *No contact made* → Email from marketing alias with alternate CTA (webinar) → after 5 days SMS if consent.
  - Otherwise → J1 content track B.
- **Goal:** new *Sales handoff created* within 120 days.

### J4 Webinar programme
- **Start:** segment SEG-02, repeating monthly; event = current month's webinar.
- Steps: Event invitation → reminder 1 day before → after event, condition *Checked in*:
  - Yes → *Activate trigger: Engagement captured* (activitytype = "Webinar Attended", sourcejourney = "J4") → Email recording + *Talk to an expert* CTA.
  - No → Email recording.

### J5 Customer onboarding
- **Start:** trigger *Customer onboarding started*. Audience Contact.
- Steps: Day 0 *Welcome aboard* (Transactional) → Day 3 *Set-up guide* → Day 14 Customer Voice survey → Day 30 condition on CSAT ≥ 4: Yes → referral ask; No → create task for account owner (via *Activate trigger* + flow, optional).

## 5. Test checklist per environment

- [ ] Create a lead → enters J1 within 5 minutes.
- [ ] Create Engagement Activities (Demo Request 40 + Webinar 20) on the lead → score 60, grade B, stage MQL, handoff created, lead exits J1, enters J2.
- [ ] Reject the handoff with *Bad timing* → stage Recycled, score 30, J3 entered on the 90-day branch.
- [ ] Re-score to MQL, accept, fill BANT, qualify → opportunity has journey + score; handoff Converted.
- [ ] Close as won → contact enters J5; 3 onboarding tasks created for the owner.

## 6. As built in Marketing Trial (dev)

Segment queries: `segments.json`. Email copy: `emails.json` (17 emails, all Ready to send, default brand sender).

| Journey | Status | How it differs from the spec above |
|---|---|---|
| J1 Welcome & nurture | Live | Repeat: never. "Link clicked within 3 days" is a wait-for-interaction step with a 3-day timeout. The click activates **Lead engagement captured** (lead audience) instead of *Engagement captured*. Exit: *Sales handoff created*. No A/B test on the subject. The welcome email has a *Take the 5-minute tour* button (alias `product-tour`); the branch counts any link click, so an unsubscribe click also counts. To limit it to the tour link, pause the journey and use per-link branches. |
| J2 MQL fast-track | Live | The Dataverse trigger exposes no date fields, so "wait until SLA due" is a fixed 1-day wait (SLA is 8 business hours). "Still pending" = lead lifecycle stage is MQL. No SMS (no SMS provider in the trial). |
| J3 Recycle & re-engage | Live | Branches on `rejectionreason`: Bad timing → 90 days → *Is now a better time?*; No contact made → *Webinar alternative*; Not a fit → exit; other → *Content track B*. No SMS. |
| J4 Webinar programme | Live | Segment SEG-02, repeats monthly. No Events app event, so "checked in" = reminder email opened within 3 days, which activates *Engagement captured* (Webinar Attended, J4). |
| J5 Customer onboarding | Live | Day 0 Welcome aboard → day 3 Set-up guide → day 14 *How are we doing?* (reply-based; no Customer Voice in the trial) → day 30 *Refer a friend*. |

**After the CI-J reinstall (2026-12-03).** The reinstall stopped every journey and trigger, so each journey
above was republished as a copy with the same name; the originals are kept as `(stopped) …`. The built-in
*Lead Created* trigger still cannot deliver events (see the README known issue), so one stand-in runs alongside:

| Journey | Status | Notes |
|---|---|---|
| J1 Welcome & nurture (interim) | Live | Segment-based copy of J1 on SEG-01, "one-time journey where newly added audience members can start any time". Same steps, exits and emails. Stop it once the relay is fixed. |

SEG-04 *MQL leads awaiting sales* and SEG-05 *Recycled leads* (lead lifecycle stage = MQL / Recycled) were
created as possible stand-ins for J2/J3 but are not used: custom triggers turned out to work.

How the switch was made: a journey's start type cannot be changed in the designer, so the copy's
`msdynmkt_journeyjson` was patched (`type 1`, `typeName "scheduled"`, `msdynmkt_triggertype 0`) and the
segment was then chosen in the designer. The audience id is the `msdynmkt_segment` id, not the
`msdynmkt_segmentdefinition` id.

Extra triggers created: **Lead engagement captured** (custom, lead audience, attributes `activitytype`, `sourcejourney`; flow *Capture lead journey engagement*) and **Sales handoff created** (Dataverse, ctso_saleshandoff create, audience lead via `ctso_leadid`).
