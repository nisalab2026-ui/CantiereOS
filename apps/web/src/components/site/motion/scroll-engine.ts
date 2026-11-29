/**
 * Coreografia allo scorrimento del sito pubblico, in un solo ciclo requestAnimationFrame (stesso motore
 * del sito Lume Studio). Il markup si attiva con attributi e il CSS trasforma i numeri scritti qui in
 * movimento (app/(marketing)/site.css):
 *
 * - `data-parallax="0.12"`: l'elemento scorre contro la pagina di quella quota della sua distanza dal
 *   centro dello schermo (`--py`, applicato con `translate` per non litigare con il `transform` di un ingresso).
 * - `data-progress`: `--vp` va da 0 a 1 mentre l'elemento attraversa lo schermo.
 * - `data-scrub`: `--sp` va da 0 a 1 mentre il paragrafo passa; le sue `.scrub-word` si accendono in fila.
 * - `data-hscroll`: sezione fissata mentre il suo `[data-hscroll-track]` scorre di lato (solo schermi larghi;
 *   sul telefono resta lo scorrimento col dito con aggancio).
 * - `data-stack`: card fisse che si impilano; ogni figlio riceve `--cover` (0 → 1) mentre la successiva lo copre.
 * - `data-marquee`: nastro di testo che gira da solo, accelera e si inclina con lo scorrimento.
 * - `[data-scroll-progress]`: riceve `--scroll`, quanto si è scesi nella pagina (linea di avanzamento, sigillo).
 *
 * Prestazioni: lo scorrimento resta quello nativo del browser (nessuno scorrimento "morbido" simulato, che
 * aggiunge ritardo). A ogni fotogramma prima si leggono tutte le posizioni, poi si scrivono i valori, e solo
 * se sono cambiati: così il browser non ricalcola la pagina a metà. `--scroll` va sugli elementi che lo usano,
 * mai su <html>, che farebbe ricalcolare gli stili di tutta la pagina. Il ciclo gira solo mentre si scorre o
 * mentre un nastro è sullo schermo. Con "riduci movimento" non parte niente.
 */
export function startScrollEngine(): () => void {
  let disposed = false;
  let frame = 0;
  let lastY = window.scrollY;
  let lastT = performance.now();
  let velocity = 0;
  const wide = window.matchMedia("(min-width: 768px)");

  type Marquee = { el: HTMLElement; track: HTMLElement; x: number; half: number; speed: number };
  type HScroll = { el: HTMLElement; track: HTMLElement; distance: number };
  let parallax: HTMLElement[] = [];
  let progress: HTMLElement[] = [];
  let scrubs: HTMLElement[] = [];
  let stacks: HTMLElement[][] = [];
  let hscrolls: HScroll[] = [];
  let marquees: Marquee[] = [];
  let pageProgress: HTMLElement[] = [];
  let maxScroll = 1;

  /** Ultimo valore scritto per ogni elemento e proprietà: si riscrive solo ciò che cambia. */
  const written = new WeakMap<HTMLElement, Record<string, string>>();
  const pending: [HTMLElement, string, string][] = [];
  const queue = (el: HTMLElement, prop: string, value: string) => {
    const prev = written.get(el);
    if (prev?.[prop] === value) return;
    pending.push([el, prop, value]);
  };
  const flush = () => {
    for (const [el, prop, value] of pending) {
      if (prop === "transform") el.style.transform = value;
      else el.style.setProperty(prop, value);
      const prev = written.get(el);
      if (prev) prev[prop] = value;
      else written.set(el, { [prop]: value });
    }
    pending.length = 0;
  };

  const measure = () => {
    parallax = Array.from(document.querySelectorAll<HTMLElement>("[data-parallax]"));
    progress = Array.from(document.querySelectorAll<HTMLElement>("[data-progress]"));
    pageProgress = Array.from(document.querySelectorAll<HTMLElement>("[data-scroll-progress]"));
    scrubs = Array.from(document.querySelectorAll<HTMLElement>("[data-scrub]"));
    for (const s of scrubs) {
      const words = s.querySelectorAll<HTMLElement>(".scrub-word");
      s.style.setProperty("--n", String(words.length));
      words.forEach((w, i) => w.style.setProperty("--i", String(i)));
    }
    stacks = Array.from(document.querySelectorAll<HTMLElement>("[data-stack]")).map(
      (el) => Array.from(el.children) as HTMLElement[],
    );
    hscrolls = Array.from(document.querySelectorAll<HTMLElement>("[data-hscroll]")).flatMap(
      (el) => {
        const track = el.querySelector<HTMLElement>("[data-hscroll-track]");
        if (!track) return [];
        if (!wide.matches) {
          el.style.height = "";
          el.removeAttribute("data-pinned");
          track.style.transform = "";
          return [];
        }
        el.setAttribute("data-pinned", "");
        const distance = Math.max(0, track.scrollWidth - window.innerWidth);
        // The section is as tall as the sideways trip, so a pixel of scroll moves the track by a pixel.
        el.style.height = `${distance + window.innerHeight}px`;
        return [{ el, track, distance }];
      },
    );
    const kept = new Map(marquees.map((m) => [m.el, m]));
    marquees = Array.from(document.querySelectorAll<HTMLElement>("[data-marquee]")).flatMap(
      (el) => {
        const track = el.firstElementChild as HTMLElement | null;
        if (!track) return [];
        // The content is written twice; looping at half the width makes the seam invisible.
        return [
          {
            el,
            track,
            x: kept.get(el)?.x ?? 0,
            half: track.scrollWidth / 2,
            speed: Number(el.dataset.marquee) || 40,
          },
        ];
      },
    );
    maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  };

  const visible = (r: DOMRect, vh: number) => r.bottom > -vh * 0.25 && r.top < vh * 1.25;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

  const update = (now: number) => {
    frame = 0;
    if (disposed) return;
    const vh = window.innerHeight;
    const y = window.scrollY;
    const dt = Math.min(64, now - lastT) || 16;
    const raw = ((y - lastY) / dt) * 16;
    velocity += (raw - velocity) * 0.18;
    lastY = y;
    lastT = now;

    // 1) Solo letture: tutte le posizioni in un colpo, prima di cambiare qualsiasi cosa.
    const rect = (el: HTMLElement) => el.getBoundingClientRect();
    const parallaxRects = parallax.map(rect);
    const progressRects = progress.map(rect);
    const scrubRects = scrubs.map(rect);
    const stackRects = stacks.map((cards) => cards.map(rect));
    const hscrollRects = hscrolls.map((h) => rect(h.el));
    const marqueeRects = marquees.map((m) => rect(m.el));

    // 2) Solo scritture.
    const page = clamp01(y / maxScroll).toFixed(4);
    for (const el of pageProgress) queue(el, "--scroll", page);
    parallax.forEach((el, i) => {
      const r = parallaxRects[i]!;
      if (!visible(r, vh)) return;
      const speed = Number(el.dataset.parallax) || 0.1;
      const offset = r.top + r.height / 2 - vh / 2;
      queue(el, "--py", `${(offset * -speed).toFixed(1)}px`);
    });
    progress.forEach((el, i) => {
      const r = progressRects[i]!;
      if (!visible(r, vh)) return;
      queue(el, "--vp", clamp01((vh - r.top) / (vh + r.height)).toFixed(3));
    });
    scrubs.forEach((el, i) => {
      const r = scrubRects[i]!;
      if (!visible(r, vh)) return;
      // Starts when the paragraph enters the lower part of the screen, done by the time it reaches the upper third.
      queue(el, "--sp", clamp01((vh * 0.88 - r.top) / (r.height + vh * 0.5)).toFixed(3));
    });
    stacks.forEach((cards, s) => {
      const rects = stackRects[s]!;
      cards.forEach((card, i) => {
        const r = rects[i]!;
        if (!visible(r, vh)) return;
        const next = rects[i + 1];
        const cover = next ? (r.bottom - next.top) / Math.max(1, r.height) : 0;
        queue(card, "--cover", clamp01(cover).toFixed(3));
      });
    });
    hscrolls.forEach((h, i) => {
      const r = hscrollRects[i]!;
      if (!visible(r, vh)) return;
      const p = clamp01(-r.top / Math.max(1, r.height - vh));
      queue(h.track, "transform", `translate3d(${(-p * h.distance).toFixed(1)}px, 0, 0)`);
      queue(h.el, "--hp", p.toFixed(3));
    });
    const lean = Math.max(-8, Math.min(8, velocity * 0.35));
    let marqueeOnScreen = false;
    marquees.forEach((m, i) => {
      if (!visible(marqueeRects[i]!, vh) || !m.half) return;
      marqueeOnScreen = true;
      const boost = 1 + Math.min(6, Math.abs(velocity) * 0.25);
      const direction = velocity < -0.5 ? -1 : 1;
      m.x -= ((m.speed * boost * direction) / 1000) * dt;
      if (m.x <= -m.half) m.x += m.half;
      if (m.x > 0) m.x -= m.half;
      queue(
        m.track,
        "transform",
        `translate3d(${m.x.toFixed(1)}px, 0, 0) skewX(${(-lean).toFixed(2)}deg)`,
      );
    });
    flush();
    // Si continua solo se un nastro è sullo schermo o la velocità non si è ancora spenta.
    if (marqueeOnScreen || Math.abs(velocity) > 0.05) schedule();
  };

  const schedule = () => {
    if (!frame && !disposed) frame = requestAnimationFrame(update);
  };

  measure();
  schedule();
  window.addEventListener("scroll", schedule, { passive: true });
  let resizeFrame = 0;
  const onResize = () => {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      measure();
      schedule();
    });
  };
  window.addEventListener("resize", onResize);
  wide.addEventListener("change", onResize);
  // Images and fonts change heights after the first measure.
  const ro = new ResizeObserver(onResize);
  ro.observe(document.body);

  return () => {
    disposed = true;
    cancelAnimationFrame(frame);
    cancelAnimationFrame(resizeFrame);
    window.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", onResize);
    wide.removeEventListener("change", onResize);
    ro.disconnect();
  };
}

/** Rilegge la pagina dopo una navigazione: nuovi elementi da muovere, nuove altezze. */
export function refreshScrollEngine(): void {
  window.dispatchEvent(new Event("resize"));
}
