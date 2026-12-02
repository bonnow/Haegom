// One icon per connection type (the same values as the server's connector metadata)
const ICONS = {
  servicenow: '🛠️',
  jira: '🧩',
  confluence: '📘',
  m365: '🗓️',
  slack: '💬',
  teams: '👥',
  rest: '🔌',
  google: '✉️',
  websearch: '🌐',
  skill: '🧠',
};

export function integrationIcon(type) {
  return ICONS[type] || '🔧';
}
