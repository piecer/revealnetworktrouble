# GATE-01 intentional failing-PR probe

This document is an isolated negative control for the authorized main-branch
merge-protection experiment. It is not a product change and must not be merged
as a normal documentation update.

The following intentionally missing relative link makes the existing
TestDocumentationContractRequiredFilesAndLocalLinks check fail, without changing
the test, CI workflow, required-check policy, or application code:

[Intentional missing target](__gate01_intentional_missing_document__.md)

Expected sequence: observe the documentation failure and failed CI required;
make one exact-head merge request with administrator enforcement unchanged;
verify policy rejection and unchanged main; close this test PR and retain the
branch and evidence. A successful-PR merge and ordinary-role acceptance are not
part of this negative-only probe.
