/** One device-local login profile; automation also works while a pane is covered. */
export const BROWSER_SESSION_PREFERENCES = {
  partition: "persist:tot-project-preview",
  backgroundThrottling: false,
  // A page navigation must not move native keyboard focus away from the user’s editor.
  focusOnNavigation: false,
} as const;
