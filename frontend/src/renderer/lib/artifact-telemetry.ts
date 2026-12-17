// Closed vocabularies for artifact session telemetry. Only these enums leave
// the machine: never a file name, path, URL, title, session name, or content.

/** Where an artifact session was started: the Scratchpad or a project. */
export const ARTIFACT_SESSION_SCOPES = ["standalone", "project"] as const;
