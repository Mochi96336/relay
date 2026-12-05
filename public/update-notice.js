// "Relay was updated": shown when the shared authentication path reports that
// this page's build differs from the Relay it reconnected to (#487). Reloading
// stays the user's choice, because a reload stops a running Mic or Take.

const notice = document.querySelector('#update-notice');
const reload = document.querySelector('#update-notice-reload');
const localFileNote = document.querySelector('#update-notice-local-file');

function show() {
  if (notice) notice.hidden = false;
}

window.addEventListener('relay-page-outdated', show);
// The Relay is back on this page's build (a rollback): nothing to reload for.
window.addEventListener('relay-page-current', () => {
  if (notice) notice.hidden = true;
});
// Announced before this module loaded (participant-auth.js keeps it).
if (window.relayPageOutdated) show();

// A local file chosen on this phone does not survive the reload: say so
// before the press, not after.
function renderLocalFileNote() {
  if (localFileNote) localFileNote.hidden = document.body.dataset.localFile !== 'on';
}
renderLocalFileNote();
if (typeof MutationObserver === 'function') {
  new MutationObserver(renderLocalFileNote).observe(document.body, { attributes: true, attributeFilter: ['data-local-file'] });
}

reload?.addEventListener('click', () => {
  window.location.reload();
});
