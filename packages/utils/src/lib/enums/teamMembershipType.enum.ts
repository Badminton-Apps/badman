/**
 * Regular or backup player on a team's player list. Badminton Vlaanderen no longer uses the
 * split (S1-V6, BAD-497): both are on the one list. Kept for the stored rows and older clients;
 * new rows get the default.
 */
export enum TeamMembershipType {
  REGULAR = "REGULAR",
  BACKUP = "BACKUP",
}
