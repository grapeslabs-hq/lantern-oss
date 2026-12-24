// The sections of a Lantern: what families most often need. Shared by the landing page (server/views.js) and the app
// (public/app.js). Names, hints and ideas are translated: cat.<id>.name, cat.<id>.hint, cat.<id>.idea.<n>
// (locales/dynamic-keys.txt lists them).
export const CATEGORIES = Object.freeze([
  { id: 'people', icon: '📞', ideas: 5 },
  { id: 'money', icon: '🏦', ideas: 5 },
  { id: 'home', icon: '🏠', ideas: 4 },
  { id: 'insurance', icon: '🛡️', ideas: 4 },
  { id: 'documents', icon: '📄', ideas: 4 },
  { id: 'digital', icon: '🔑', ideas: 5 },
  { id: 'wishes', icon: '🕊️', ideas: 4 },
  { id: 'letters', icon: '✉️', ideas: 3 },
])
export const CATEGORY_IDS = CATEGORIES.map((c) => c.id)
