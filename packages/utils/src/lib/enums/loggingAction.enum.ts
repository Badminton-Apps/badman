export enum LoggingAction {
  AssemblyDownloaded = "AssemblyDownloaded",
  EnrollemntSaved = "EnrollemntSaved",
  EnrollmentSubmitted = "EnrollmentSubmitted",

  EncounterChanged = "EncounterChanged",

  SendNotification = "SendNotification",

  ResultPushed = "ResultPushed",
  ResultPushSkipped = "ResultPushSkipped",

  GameDeleted = "GameDeleted",

  LineUpRuleChanged = "LineUpRuleChanged",

  // Audit entries (BAD-473): `meta` holds { entity, id, actorId, before, after, requestId }.
  RoleChanged = "RoleChanged",
  RoleMembersChanged = "RoleMembersChanged",
  RoleDeleted = "RoleDeleted",
  ClaimChanged = "ClaimChanged",
  RecordDeleted = "RecordDeleted",
  RecordRestored = "RecordRestored",
  ProfileClaimed = "ProfileClaimed",
  ProfileClaimDecided = "ProfileClaimDecided",
  ProfileUnlinked = "ProfileUnlinked",
}
