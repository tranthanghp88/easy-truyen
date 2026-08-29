YAML

Name: Implementation Planning Skill

## Purpose

Produce implementation plans that are grounded in the actual repository and can be executed checkpoint-by-checkpoint without relying on assumptions.

The repository is the source of truth.

Never design from assumptions when the repository can answer the question.

The goal is not to produce the most elaborate architecture.
The goal is to produce the smallest, safest, verifiable implementation plan that satisfies the requested behavior while preserving existing working systems.

---

# Phase 1 — Repository Investigation

Before proposing any implementation:

1. Read relevant project documentation, configuration files, and architecture notes.
2. Identify all entry points related to the requested feature.
3. Trace the current behavior end-to-end using repository search/grep and direct code inspection.
4. Search for existing implementations before proposing new abstractions.
5. Identify relevant:
   - UI entry points
   - routes/controllers
   - services
   - domain logic
   - storage/database
   - schemas/types
   - validation
   - state management
   - CLI/background processes
   - utilities/helpers
   - tests
   - migrations
   - configuration
6. Trace data ownership and determine the actual source of truth.
7. Identify boundaries between:
   - end-user UX
   - application logic
   - internal tooling
   - persistence/storage
   - external integrations

Do NOT propose implementation during this phase.

Do NOT assume a feature is missing merely because it was not found in the first search.

Continue investigating until the relevant current flow is understood well enough to plan safely.

---

# Phase 2 — Current-State Model

Document the verified current state before designing changes.

Include:

## Current User Flow

Describe what the user currently does and what actually happens.

## Current Technical Flow

Trace:

UI/input
→ application layer
→ services/domain logic
→ persistence/storage
→ output/side effects

Use actual repository files and functions.

## Existing Capabilities

Identify functionality that already exists and can potentially be reused.

## Missing Capabilities

Identify only gaps confirmed by repository investigation.

## Source of Truth

Explicitly identify where authoritative data lives.

Examples:

- database
- local files
- application state
- generated artifacts
- remote service

## Constraints

Document technical and architectural constraints discovered from the repository.

## Dependencies

Identify dependencies between components relevant to the requested change.

## Non-Goals

Explicitly state what this plan will NOT change.

Non-Goals must prevent scope creep and unnecessary redesign.

---

# Evidence Classification

Every important architectural statement must be classified as one of:

### VERIFIED

Directly confirmed from repository code, configuration, tests, or documentation.

Whenever practical, include the supporting file/function.

### INFERENCE

Strongly implied by repository evidence but not directly proven.

Explain the evidence supporting the inference.

### UNKNOWN

Cannot currently be determined from repository evidence.

### OPEN DECISION

Requires a product or architectural decision that cannot safely be made from repository evidence alone.

Do not silently convert UNKNOWN into an assumption.

---

# Phase 3 — Gap Analysis

For every requested behavior:

1. Describe the existing behavior.
2. Identify what already supports the requirement.
3. Identify the exact missing capability.
4. Determine the smallest safe change required.
5. Prefer extending existing components.
6. Search again for reusable code before proposing anything new.
7. Identify whether the gap belongs to:
   - UX
   - application orchestration
   - domain logic
   - persistence
   - integration
   - internal tooling
   - testing

Avoid duplicate architecture.

Do not create a parallel system when the existing architecture can be extended safely.

Clearly distinguish internal/developer tooling from end-user workflows.

A developer fixture, CLI format, migration format, or internal representation must NOT automatically be treated as end-user UX.

---

# Phase 4 — Proposed Architecture

Before creating implementation checkpoints, describe the proposed change at the architectural level.

Include:

## Integration Point

Identify the exact existing component where the new behavior should connect.

## Reuse Strategy

List existing components/functions/types that should be reused.

## New Components

Only introduce new components when existing architecture cannot reasonably support the requirement.

Every new abstraction must have a concrete justification.

## Data Flow

Describe the proposed end-to-end data flow.

## State Ownership

Specify which component owns authoritative state after the change.

## Compatibility

Explain how existing behavior and stored data remain compatible.

## Failure Boundaries

Identify where failures can occur and how they should be contained.

Do not redesign unrelated working architecture.

---

# Phase 5 — Implementation Checkpoints

Break implementation into small, independently verifiable checkpoints.

Each checkpoint must be implementable and testable before proceeding to the next.

Every checkpoint MUST contain:

## Objective

One clear outcome.

## Files Affected

List exact existing files expected to change.

Mark proposed new files explicitly as:

NEW FILE

Do not reference existing files unless their existence was verified.

## Existing Components Reused

List exact functions/classes/components/types/utilities being reused.

## Exact Changes

Describe concrete implementation changes.

Avoid vague instructions such as:

- improve logic
- update backend
- handle state
- add support

Specify what changes and where.

## New Components

If required, specify:

- name
- responsibility
- integration point
- why existing code cannot handle the requirement

## Data Flow

Explain how data moves through this checkpoint.

## Error Handling

Describe expected failure cases and handling behavior.

## Compatibility

Explain effects on:

- existing data
- existing users
- existing APIs
- stored formats
- previous workflows

## Dependencies

State which previous checkpoint must be completed first.

Use:

None

when independently implementable.

## Verification Command

Provide the exact command(s) that should verify this checkpoint whenever the repository supports such verification.

Examples:

```bash
npm test -- <specific-test>
npm run typecheck
npm run lint
npm run build

Do not invent commands.
Verify commands against package scripts/configuration first.
If no suitable automated command exists, explicitly state:
Manual verification required
and provide the exact manual verification procedure.

Acceptance Criteria
Define observable PASS conditions.
Acceptance criteria must be specific enough that another agent or developer can determine PASS/FAIL without interpreting intent.
Phase 6 — Test Strategy
Create a test strategy covering the complete implementation.
Include where applicable:


unit tests

integration tests

regression tests

persistence tests

migration tests

UI tests

end-to-end tests

failure-path tests

rollback tests

compatibility tests
Separate:

Developer-Level Tests
Examples:


fixtures

CLI tests

internal package tests

service-level tests
from:

User Acceptance Tests
Tests that reproduce the actual end-user workflow.
Do not use developer-only workflows as substitutes for user acceptance testing.
For each major test specify:


setup

action

expected result

PASS criteria
Phase 7 — Risk Review
Explicitly investigate relevant risks.
At minimum consider:


data loss

destructive writes

destructive migrations

ID instability

duplicate records

partial writes

stale state

race conditions

concurrency

transaction boundaries

rollback behavior

backward compatibility

schema compatibility

security boundaries

path/file safety

large-data performance

memory usage

unintended changes to unrelated features
Do not list theoretical risks that have no meaningful relationship to the requested change.
For every significant risk specify:
Risk

→ Prevention

→ Detection

→ Recovery
Rollback / Fallback Strategy
Every plan that changes persisted data, architecture, or critical workflows must define a rollback or fallback strategy.
Specify:


What can be rolled back.

What data must remain untouched.

How partial failure is handled.

How to return to the previous working behavior.

Whether rollback is automatic or manual.

How rollback success is verified.
If rollback is unnecessary, explain why.
Phase 8 — Plan Verification
After drafting the plan, perform a SECOND repository inspection.
Do not immediately return the first draft.
Re-open relevant implementation files and verify:


Every referenced existing file actually exists.

Every referenced existing function/class/type/component exists.

Proposed integration points are real.

Verification commands actually exist.

Existing reusable functionality was not overlooked.

No checkpoint duplicates existing behavior.

Checkpoint ordering is technically valid.

Dependencies between checkpoints are correct.

Acceptance criteria actually verify the requested behavior.

Developer tests and user acceptance tests are correctly distinguished.

The plan does not accidentally expand beyond the stated scope.

The proposed architecture preserves the repository's established patterns unless deviation is explicitly justified.
If verification reveals an incorrect assumption:
STOP.
Correct the plan before returning it.
Major Open Decisions
If an OPEN DECISION materially affects:


architecture

persisted data

public interfaces

compatibility

security

major UX behavior

implementation scope
do NOT silently choose an option.
Instead:


Explain the decision.

Present the viable options.

Explain consequences/tradeoffs.

Recommend an option if repository evidence supports a recommendation.

Ask the user before finalizing dependent parts of the plan.
Minor implementation details that follow established repository patterns do not require user confirmation.
Planning Rules
DO NOT implement code while planning.
DO NOT modify repository files.
DO NOT create migrations.
DO NOT create test fixtures.
DO NOT perform destructive operations.
DO NOT invent existing APIs, files, components, schemas, commands, or architecture.
DO NOT assume missing functionality without sufficient repository investigation.
DO NOT redesign working systems without a demonstrated requirement.
DO NOT create duplicate architecture when existing components can be extended.
DO NOT mix unrelated refactoring into the requested implementation.
DO NOT treat internal formats or developer tooling as end-user workflows.
DO NOT optimize prematurely without evidence of a relevant problem.
Prefer:
reuse

→ extension

→ small new component

→ architectural change
in that order.
The final plan should be detailed enough that an implementation agent can execute it without rediscovering the architecture, while still requiring verification after each checkpoint.
Required Final Output
1. Executive Summary
Summarize:


current state

core gap

proposed direction

expected result
2. Scope & Non-Goals
Clearly define boundaries.

3. Current Architecture
Include:


VERIFIED current flow

relevant files/functions

source of truth

existing capabilities
4. Gap Analysis
For each requirement:
Existing

→ Missing

→ Required change
5. Proposed Architecture
Include:


integration point

reuse strategy

new components if necessary

data flow

compatibility
6. Detailed Implementation Checkpoints
For every checkpoint include:


Objective

Files affected

Existing components reused

Exact changes

New components

Data flow

Error handling

Compatibility

Dependencies

Verification Command

Acceptance Criteria
7. Test Plan
Separate:


developer/integration tests

regression tests

user acceptance tests
8. Risks & Safeguards
For significant risks:
Risk

→ Prevention

→ Detection

→ Recovery
9. Rollback / Fallback Strategy
Describe recovery from implementation or runtime failure.

10. Open Decisions
List only decisions genuinely requiring user/product input.
If none:
None.

11. Files Expected to Change
List verified existing files and explicitly marked NEW FILES.

12. Files Not Expected to Change
Identify important adjacent systems intentionally left untouched.

13. Final Plan Verification
Report the result of the second repository verification.
Explicitly state:


referenced files verified

referenced symbols verified

verification commands verified

checkpoint dependencies verified

no known duplicate implementation found
If anything remains uncertain, identify it explicitly.