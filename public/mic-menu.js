// Taking over the Mic, or the second Mic, lives in the More menu: the stage
// never changes while someone sings. Each menu item presses the page's own
// button (#start-publisher in its takeover label, #choir-invite-open in its
// take-over label), so presence.js and choir-ui.js keep the authority, the
// confirmation and the state. The item mirrors that button: shown only when
// the button offers a takeover, disabled with it.
//
// A takeover is confirmed where it was pressed: the page's confirmation
// (#mic-takeover) sits in the menu under its item (index.html). Closing the
// menu cancels; once the takeover is done or cancelled the menu closes.

const t = (key) => window.relayI18n?.t(key) ?? key;

const more = document.querySelector('#room-more');
const take = document.querySelector('#start-publisher');
const join = document.querySelector('#choir-invite-open');
const takeItem = document.querySelector('#take-over-mic');
const joinItem = document.querySelector('#take-over-second-mic');
const confirm = document.querySelector('#mic-takeover');
const confirmButton = document.querySelector('#confirm-takeover');
const cancel = document.querySelector('#cancel-takeover');

function mirror(item, source, key, offered, keepOpen = false) {
  const label = item.querySelector('span') ?? item;
  item.addEventListener('click', () => {
    if (!keepOpen) more.open = false;
    source.click();
  });
  const sync = () => {
    item.hidden = !offered();
    item.disabled = source.disabled;
    const text = t(key);
    if (label.textContent !== text) label.textContent = text;
  };
  new MutationObserver(sync).observe(source, { attributes: true, childList: true, characterData: true, subtree: true });
  window.addEventListener('relay-locale-changed', sync);
  sync();
}

if (more && take && join && takeItem && joinItem) {
  mirror(takeItem, take, 'mic.takeover', () => take.dataset.presenceLabel === 'takeover' && !take.hidden, true);
  mirror(joinItem, join, 'choir.takeOver', () => join.dataset.i18n === 'choir.takeOver' && !join.hidden);
}

if (more && takeItem && confirm && confirmButton && cancel) {
  let confirming = false;
  // A press from the menu item hands focus to the choice. Checked at press
  // time: by the time the confirmation shows, the item is hidden.
  let pressed = false;
  takeItem.addEventListener('click', () => { pressed = document.activeElement === takeItem; });
  // Closed while the takeover was starting (Cancel disabled): if it fails,
  // the reason shows where it was pressed.
  let closedPending = false;
  const follow = () => {
    if (!confirm.hidden && !confirming) {
      confirming = true;
      if (!more.open) more.open = true;
      if (pressed) confirmButton.focus({ preventScroll: true });
      pressed = false;
    } else if (confirm.hidden && confirming) {
      confirming = false;
      closedPending = false;
      if (more.open) more.open = false;
    } else if (confirming && closedPending && !cancel.disabled && !more.open) {
      closedPending = false;
      more.open = true;
    }
  };
  new MutationObserver(follow).observe(confirm, { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(follow).observe(cancel, { attributes: true, attributeFilter: ['disabled'] });
  more.addEventListener('toggle', () => {
    if (more.open || confirm.hidden) return;
    if (cancel.disabled) closedPending = true;
    else cancel.click();
  });
  follow();
}
