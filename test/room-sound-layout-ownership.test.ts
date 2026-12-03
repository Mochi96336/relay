import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/** Rules naming one of these ids in a paint layer change only how it looks. */
function paintsOnly(css: string, ids: RegExp) {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^}]*)\}/g)]
    .filter(([, selector]) => ids.test(selector))
    .every(([, , body]) => body.split(';').map((d) => d.trim()).filter(Boolean)
      .every((d) => /^(opacity|color)\s*:/.test(d)));
}

const ia = readFileSync(new URL('../public/live-ia.css', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../public/live-p0-layout.css', import.meta.url), 'utf8');
const paint = readFileSync(new URL('../public/room-sound-ui.css', import.meta.url), 'utf8');
const actions = readFileSync(new URL('../public/action-language.css', import.meta.url), 'utf8');

test('P0 is the only Room sound rail geometry owner', () => {
  assert.match(layout, /\.local-sound-control \{[\s\S]*?grid-template-columns:\s*44px minmax\(0, 1fr\) auto/);
  assert.match(layout, /#listen-toggle \{[\s\S]*?width:\s*44px;[\s\S]*?height:\s*44px/);
  assert.match(layout, /#listen-gain-value \{[\s\S]*?width:\s*44px;/, 'the Mic rail\'s value column, so both rails end alike');

  assert.doesNotMatch(ia, /\.local-sound-control/,
    'Live IA must not keep a second Room sound layout contract');
  assert.doesNotMatch(ia, /#listen-toggle\s*\{/,
    'Live IA must not size or position the Room sound toggle');
  assert.doesNotMatch(ia, /(?:^|\n)\s*#listen-adjust-state\s*\{|(?:^|\n)\s*#listen-note\s*\{/,
    'Live IA must not give Room sound semantic copy measured layout');

  assert.doesNotMatch(paint, /#listen-adjust-state/, 'Room sound state CSS paints state only');
  assert.ok(paintsOnly(paint, /#listen-gain-value/), 'Room sound state CSS paints state only');
  assert.match(actions, /#listen-toggle \{[\s\S]*?min-height:\s*44px;/,
    'the shared action layer may retain the cross-Live touch-target policy');
});

test('duplicate Room sound action-note suppression remains presentation-only', () => {
  const declarations = ia.match(
    /body\[data-listen="muted"\] #listen-note,[^{]*\{([^}]*)\}/,
  )?.[1];

  assert.ok(declarations, 'expected the duplicate Room sound action-note suppression rule');
  assert.match(declarations, /display:\s*none;/);
  assert.doesNotMatch(declarations, /(?:width|height|margin|padding|grid-template|position)\s*:/,
    'mute-state suppression must not regain rail geometry ownership');
});
