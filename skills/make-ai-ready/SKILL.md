---
name: make-ai-ready
description: Fill the 19 AI-Readiness (rai:*) fields of a draft from its files and description, then check the Croissant, FAIR² and data card exports. Use when the user wants a dataset to be AI-ready, FAIR², or to have a complete data card.
license: Apache-2.0
metadata:
  author: "Martin Klein"
  version: "0.1"
---

## Scope

Works on the user's **draft** (an unpublished one, or an edit draft opened with `invenio_edit_record`; public records are refused). The fields are the instance's "AI-Readiness" section of the deposit form, stored as `custom_fields` keys `rai:<property>` (Croissant RAI 1.0).

## Steps

1. **Check where it stands**: `invenio_check_ai_readiness` with `draft: true` lists filled, missing and assumed fields.
2. **Read the evidence**: `invenio_get_record` (`draft: true`) for the description and methods, `invenio_list_files` and `invenio_read_file` for READMEs, codebooks, CSV headers and scripts.
3. **Draft each missing field** in plain text, one to four sentences, from that evidence only. Where you infer rather than read something, start the text with `Assumption:` so a person can confirm it later. Leave a field empty rather than invent facts about people, consent, sensitive data or legal terms; list those as questions for the user.
4. **Show the proposed values to the user** before writing, grouped as Data life cycle, Compliance, Labeling, Safety and FAIRness.
5. **Write** the approved values with `invenio_update_draft` `custom_fields` (e.g. `{"rai:dataCollection": "..."}`) in one call.
6. **Re-check** with `invenio_check_ai_readiness` (`draft: true`). After the user publishes the record in the web UI, `invenio_export_record` with `croissant`, `fair2` and `genesis_datacard` shows the exports.

## Fields

dataCollection, dataCollectionType, dataCollectionMissingData, dataCollectionRawData, dataPreprocessingProtocol, personalSensitiveInformation, dataManipulationProtocol, dataImputationProtocol, dataReleaseMaintenancePlan, dataAnnotationProtocol, dataAnnotationPlatform, dataAnnotationAnalysis, annotationsPerItem, annotatorDemographics, machineAnnotationTools, dataUseCases, dataLimitations, dataBiases, dataSocialImpact.
