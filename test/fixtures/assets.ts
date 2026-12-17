// Stands in for the build's `virtual:hitch/assets` module in the SDK's server tests
// (alias in vitest.server.config.ts). Every entry is inline HTML (ADR 0014).
export default {
  buildId: "b_test",
  widgets: {
    lesson: {
      html: '<!doctype html><html lang="en"><head><title>Lesson</title></head><body><div id="root">lesson</div></body></html>',
    },
    quiz: {
      html: '<!doctype html><html lang="en"><body><div id="root">quiz</div></body></html>',
    },
    game: {
      html: '<!doctype html><html lang="en"><body><div id="root">game</div></body></html>',
    },
    form: {
      html: '<!doctype html><html lang="en"><body><div id="root">form</div></body></html>',
    },
    card: { html: '<!doctype html><html lang="en"><body><div id="root">card</div></body></html>' },
  },
};
