// Retired shared conversation replies must stay private and cannot be resumed.
export const isRetiredTotGroupThread = (id?: string | null) => id?.startsWith("tot-group:") === true;
