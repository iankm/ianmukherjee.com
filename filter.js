// Project filter: All / Work / Personal.
// Items that leave fade out, the rest glide to their new spots, and items that arrive fade in.
(() => {
  const buttons = document.querySelectorAll('.filter button');
  const items = [...document.querySelectorAll('.projects li[data-kind]')];
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const FADE_OUT = 180;
  const MOVE = 380;
  const FADE_IN = 320;
  const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

  let run = 0; // bumps on every click so a newer click cancels an older animation

  function finishAll() {
    items.forEach((li) => li.getAnimations().forEach((a) => a.cancel()));
  }

  async function apply(kind) {
    const token = ++run;
    finishAll();

    const show = (li) => kind === 'all' || li.dataset.kind === kind;
    const leaving = items.filter((li) => !li.hidden && !show(li));
    const entering = items.filter((li) => li.hidden && show(li));
    const staying = items.filter((li) => !li.hidden && show(li));

    if (reduceMotion.matches) {
      items.forEach((li) => (li.hidden = !show(li)));
      return;
    }

    // 1. fade out what's leaving (it still holds its space while it fades)
    if (leaving.length) {
      await Promise.all(
        leaving.map(
          (li) =>
            li.animate([{ opacity: 1 }, { opacity: 0 }], {
              duration: FADE_OUT,
              easing: 'ease-out',
              fill: 'forwards',
            }).finished
        )
      ).catch(() => {});
      if (token !== run) return;
    }

    // 2. remember where the staying items are, then swap the list
    const before = new Map(staying.map((li) => [li, li.getBoundingClientRect()]));
    leaving.forEach((li) => {
      li.getAnimations().forEach((a) => a.cancel());
      li.hidden = true;
    });
    entering.forEach((li) => (li.hidden = false));

    // 3. glide the staying items from their old spots to their new ones
    staying.forEach((li) => {
      const a = before.get(li);
      const b = li.getBoundingClientRect();
      const dy = a.top - b.top;
      if (Math.abs(dy) < 1) return;
      li.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
        { duration: MOVE, easing: EASE }
      );
    });

    // 4. fade in what's arriving, just after the glide starts
    entering.forEach((li) =>
      li.animate(
        [
          { opacity: 0, transform: 'translateY(12px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        { duration: FADE_IN, delay: 120, easing: EASE, fill: 'backwards' }
      )
    );
  }

  buttons.forEach((btn) =>
    btn.addEventListener('click', () => {
      buttons.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      apply(btn.dataset.filter);
    })
  );
})();
