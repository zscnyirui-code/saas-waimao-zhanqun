// The looks of the blocks in extended-blocks.ts beyond their first one, which draws as it always did.
// Browser code: no node modules here.

/** Lines and marks in the brand color. On a section in that color they take the color of its text. */
const MARK = 'var(--look-mark, var(--color-primary))'
const EDGE = '1px solid var(--color-border)'
const BOX = `background: var(--color-surface); border: ${EDGE};`
/** Read by nobody aloud, where the browser knows how to say so */
const sign = (text: string) => `content: "${text}"; content: "${text}" / "";`
const WIDE = '@media (min-width: 48rem)'

// What stands on a surface of its own keeps the theme's text color on a section in the brand color ...
const ON_SURFACE = [
  '.grid-look-cards .grid-items > *',
  '.tabs-look-folder :is(.tab-panel, .tab-btn[aria-selected="true"])',
  '.contactform-look-card > .container',
  '.contactform-look-side form',
  '.customerlogos-look-boxed .partner-logo-item',
  '.datatable-look-striped tbody tr:nth-child(even)',
  '.legaldocument-look-paper',
  '.aboutstory-look-panel',
  '.utilitymessage-look-card > .container',
]
// ... and what no longer stands on one takes the section's
const OFF_SURFACE = [
  '.accordion-look-lines details',
  '.companytimeline-look-line .timeline-item',
  '.companytimeline-look-across .timeline-item',
  '.testimonials-look-large .card',
  '.testimonials-look-lined .card',
]
const onBrand = (parts: readonly string[]) => parts.map((part) => `.block-section.bg-primary ${part}`).join(', ')

export const LOOKS_EXTENDED_CSS: readonly string[] = [
  '.block-section.bg-primary { --look-mark: var(--color-on-primary); }',
  `${onBrand(ON_SURFACE)} { color: var(--color-text); --look-mark: var(--color-primary); }`,
  `${onBrand(OFF_SURFACE)} { color: inherit; }`,

  // Grid: every part on a card of its own, or under a thick line
  `.grid-look-cards .grid-items > * { ${BOX} border-radius: var(--radius-md); padding: 1rem; box-shadow: var(--shadow-card); min-inline-size: 0; }`,
  `.grid-look-topline .grid-items > * { border-block-start: 3px solid ${MARK}; padding-block-start: 1rem; min-inline-size: 0; }`,

  // Divider: its words between two dashed lines, or under a short bar
  '.divider-look-dashed, .divider-look-short { display: flex; align-items: center; gap: 1rem; inline-size: 100%; max-inline-size: var(--container-max); margin-inline: auto; padding-inline: 1rem; }',
  '.divider-look-dashed hr { flex: 1; margin: 0.75rem 0; border: 0; border-block-start: 2px dashed color-mix(in srgb, currentColor 45%, transparent); }',
  '.divider-look-dashed:has(span)::after { content: ""; flex: 1; border-block-start: 2px dashed color-mix(in srgb, currentColor 45%, transparent); }',
  '.divider-look-short { flex-direction: column; gap: 0.5rem; }',
  `.divider-look-short hr { inline-size: 4rem; block-size: 4px; margin: 0.75rem 0 0; border: 0; border-radius: 999px; background: ${MARK}; }`,

  // Breadcrumb: one line of words, or a row of labels. The sign between them says that one is inside the other.
  ':is(.breadcrumb-look-path, .breadcrumb-look-pills) ol { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.5rem; list-style: none; margin: 0; padding: 0; }',
  '.breadcrumb-look-path li { display: inline-flex; align-items: center; color: var(--color-text-muted); }',
  `:is(.breadcrumb-look-path, .breadcrumb-look-pills) li + li::before { ${sign('/')} margin-inline-end: 0.5rem; }`,
  '.breadcrumb-look-path li > :not(meta) { display: inline-flex; align-items: center; min-block-size: 44px; color: inherit; }',
  `.breadcrumb-look-pills li > :not(meta) { display: inline-flex; align-items: center; min-block-size: 44px; padding-inline: 1rem; ${BOX} border-radius: 999px; color: var(--color-text); text-decoration: none; }`,
  '.breadcrumb-look-pills li { display: inline-flex; align-items: center; }',
  '.breadcrumb-look-pills li:last-child > :not(meta) { font-weight: 600; background: var(--color-primary); border-color: var(--color-primary); color: var(--color-on-primary); }',

  // ProductGallery: the first picture large with the others beside it, or every picture in a frame. A picture is never
  // cut. The library's pictures carry a row of their own on the element, which gives way here.
  '.productgallery-look-feature .gallery-grid, .productgallery-look-framed .gallery-grid { display: grid !important; max-width: none !important; align-items: stretch !important; }',
  '.productgallery-look-feature .gallery-grid { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; gap: 0.75rem !important; }',
  '.productgallery-look-framed .gallery-grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr)) !important; gap: 1.5rem !important; }',
  ':is(.productgallery-look-feature, .productgallery-look-framed) figure { margin: 0; min-inline-size: 0; }',
  '.productgallery-look-feature .gallery-img { inline-size: 100%; block-size: 100%; aspect-ratio: 1; object-fit: contain; background: var(--color-surface); border-radius: var(--radius-md); }',
  '.productgallery-look-feature figure:first-child { grid-column: 1 / -1; }',
  '.productgallery-look-feature figure:first-child .gallery-img { aspect-ratio: 4 / 3; }',
  `${WIDE} { .productgallery-look-feature .gallery-grid { grid-template-columns: repeat(4, minmax(0, 1fr)) !important; } .productgallery-look-feature figure:first-child, .productgallery-look-feature figure:nth-child(2):last-child { grid-column: span 2; grid-row: span 2; } .productgallery-look-feature figure:first-child .gallery-img { aspect-ratio: 1; } .productgallery-look-feature figure:only-child { grid-column: 1 / -1; } .productgallery-look-feature figure:only-child .gallery-img { aspect-ratio: 16 / 9; } }`,
  `.productgallery-look-framed figure { ${BOX} border-radius: var(--radius-lg); padding: 1rem; box-shadow: var(--shadow-card); }`,
  '.productgallery-look-framed .gallery-img { inline-size: 100%; aspect-ratio: 4 / 3; object-fit: contain; }',

  // VariantSelector: large buttons, or one choice under the other
  ':is(.variantselector-look-buttons, .variantselector-look-rows) fieldset { border: 0; margin: 0; padding: 0; min-inline-size: 0; }',
  ':is(.variantselector-look-buttons, .variantselector-look-rows) legend { padding: 0; font-weight: 600; }',
  ':is(.variantselector-look-buttons, .variantselector-look-rows) .variant-chip { min-block-size: 48px; font-size: 1rem; color: var(--color-text); cursor: pointer; }',
  '.variantselector-look-buttons .variant-chip { position: relative; justify-content: center; min-inline-size: 6rem; padding-inline: 1.25rem; border-radius: var(--radius-md); font-weight: 600; }',
  '.variantselector-look-buttons input { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; margin: 0; opacity: 0; cursor: pointer; }',
  `.variantselector-look-buttons .variant-chip:has(:checked) { background: var(--color-primary); border-color: ${MARK}; color: var(--color-on-primary); }`,
  `.variantselector-look-buttons .variant-chip:has(:focus-visible) { outline: 2px solid ${MARK}; outline-offset: 2px; }`,
  '@media (forced-colors: active) { .variantselector-look-buttons .variant-chip:has(:checked) { border: 3px solid Highlight; } }',
  `.variantselector-look-rows .variant-chips { display: grid; gap: 0; max-inline-size: 32rem; ${BOX} border-radius: var(--radius-md); overflow: hidden; }`,
  '.variantselector-look-rows .variant-chip { accent-color: var(--color-primary); border: 0; border-inline-start: 4px solid transparent; border-radius: 0; gap: 0.75rem; }',
  `.variantselector-look-rows .variant-chip + .variant-chip { border-block-start: ${EDGE}; }`,
  '.variantselector-look-rows .variant-chip:has(:checked) { border-inline-start-color: var(--color-primary); font-weight: 700; }',
  '.variantselector-look-rows input:focus-visible { outline-offset: 1px; }',

  // RelatedProducts: a row to push sideways, or a short list with small pictures
  '.relatedproducts-look-strip .card-grid { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; padding-block: 0.25rem 1rem; }',
  '.relatedproducts-look-strip .card { flex: 0 0 min(80%, 17rem); scroll-snap-align: start; display: flex; flex-direction: column; gap: 0.75rem; }',
  '.relatedproducts-look-list .card-grid { grid-template-columns: minmax(0, 1fr); gap: 0.75rem; }',
  `${WIDE} { .relatedproducts-look-list .card-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }`,
  '.relatedproducts-look-list .card:has(> .card-img) { display: grid; grid-template-columns: 6rem minmax(0, 1fr); gap: 1rem; align-items: center; }',
  '.relatedproducts-look-list .card { padding: 0.75rem; box-shadow: none; }',
  '.relatedproducts-look-list .card h3 { margin: 0; font-size: 1.05rem; }',
  '.relatedproducts-look-list .card-img { inline-size: 6rem; aspect-ratio: 1; object-fit: cover; border-radius: var(--radius-sm); --picture-radius: var(--radius-sm); }',

  // CompanyTimeline: years along a line, or side by side under one
  ':is(.companytimeline-look-line, .companytimeline-look-across) .timeline-list { display: grid; list-style: none; margin: 0; padding: 0; }',
  ':is(.companytimeline-look-line, .companytimeline-look-across) .timeline-item { position: relative; background: none; border: 0; border-radius: 0; box-shadow: none; padding: 0; }',
  ':is(.companytimeline-look-line, .companytimeline-look-across) .timeline-item > :last-child { margin-block-end: 0; }',
  `.companytimeline-look-line .timeline-list { gap: 1.75rem; margin-inline-start: 0.5rem; border-inline-start: 3px solid ${MARK}; padding-inline-start: 1.5rem; }`,
  `.companytimeline-look-line .timeline-item::before { content: ""; position: absolute; inset-inline-start: calc(-1.5rem - 9.5px); inset-block-start: 0.4rem; inline-size: 16px; block-size: 16px; border-radius: 50%; background: ${MARK}; }`,
  '.companytimeline-look-line .timeline-year { font-weight: 700; font-size: 1.1rem; }',
  '.companytimeline-look-across .timeline-list { grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: 2rem 1.5rem; }',
  `.companytimeline-look-across .timeline-item { border-block-start: 3px solid ${MARK}; padding-block-start: 1rem; }`,
  '.companytimeline-look-across .timeline-year { display: block; font-family: var(--font-heading); font-weight: var(--heading-weight); font-size: 2rem; line-height: 1.2; }',

  // CustomerLogos: each on a card of its own, or in one line between two rules. A logo keeps to its place at any file size.
  ':is(.customerlogos-look-boxed, .customerlogos-look-band) .partner-logos-grid { max-width: none !important; list-style: none; margin: 0; }',
  '.customerlogos-look-boxed .partner-logos-grid { display: grid !important; grid-template-columns: repeat(auto-fill, minmax(min(100%, 9rem), 1fr)) !important; align-items: stretch !important; gap: 1rem; padding: 0; }',
  `.customerlogos-look-boxed .partner-logo-item { display: grid; justify-items: center; align-content: center; gap: 0.75rem; min-block-size: 9rem; padding: 1rem; ${BOX} border-radius: var(--radius-md); text-align: center; }`,
  ':is(.customerlogos-look-boxed, .customerlogos-look-band) .partner-logo { inline-size: auto; object-fit: contain; }',
  '.customerlogos-look-boxed .partner-logo { max-block-size: 4.5rem; }',
  '.customerlogos-look-band .partner-logos-grid { display: flex !important; flex-wrap: wrap; justify-content: center; gap: 1.25rem 2.5rem !important; border-block: 1px solid color-mix(in srgb, currentColor 30%, transparent); padding: 1.5rem 0 !important; }',
  '.customerlogos-look-band .partner-logo-item { display: flex; align-items: center; gap: 0.75rem; font-weight: 600; }',
  '.customerlogos-look-band .partner-logo { max-block-size: 2.75rem; }',

  // Testimonials: large words in the middle, or a line beside each
  ':is(.testimonials-look-large, .testimonials-look-lined) .card { background: none; border: 0; border-radius: 0; box-shadow: none; }',
  ':is(.testimonials-look-large, .testimonials-look-lined) blockquote { margin: 0 0 0.75rem; }',
  ':is(.testimonials-look-large, .testimonials-look-lined) .testimonial-author { margin: 0; }',
  '.testimonials-look-large { text-align: center; }',
  '.testimonials-look-large .card-grid { grid-template-columns: minmax(0, 48rem); justify-content: center; gap: 0; }',
  '.testimonials-look-large .card { padding: 1.5rem 0; }',
  '.testimonials-look-large .card + .card { border-block-start: 1px solid color-mix(in srgb, currentColor 30%, transparent); }',
  '.testimonials-look-large blockquote { font-family: var(--font-heading); font-size: 1.5rem; line-height: 1.45; }',
  `.testimonials-look-large blockquote::before { ${sign('\\201C')} display: block; block-size: 2.5rem; font-size: 4rem; line-height: 1; color: ${MARK}; }`,
  '.testimonials-look-lined .card-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); gap: 2rem; }',
  `.testimonials-look-lined .card { border-inline-start: 4px solid ${MARK}; padding: 0; padding-inline-start: 1.25rem; }`,
  '.testimonials-look-lined blockquote { font-size: 1.1rem; }',

  // ContactForm: all of it on a card in the middle, or the words beside a form on a card
  `.contactform-look-card > .container { inline-size: calc(100% - 2rem); max-inline-size: 40rem; ${BOX} border-radius: var(--radius-lg); padding: clamp(1.25rem, 5vw, 2.5rem); box-shadow: var(--shadow-card); }`,
  `.contactform-look-side form { ${BOX} border-radius: var(--radius-lg); padding: clamp(1rem, 4vw, 2rem); box-shadow: var(--shadow-card); }`,
  `${WIDE} { .contactform-look-side > .container { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); grid-template-rows: auto 1fr; column-gap: 3rem; align-items: start; } .contactform-look-side > .container > :not(form) { grid-column: 1; } .contactform-look-side form { grid-column: 2; grid-row: 1 / span 2; } }`,

  // WhatsAppButton: a large round button in the middle, or one as wide as the page
  '.whatsappbutton-look-pill, .whatsappbutton-look-wide { inline-size: 100%; max-inline-size: var(--container-max); margin-inline: auto; padding-inline: 1rem; }',
  '.whatsappbutton-look-pill { text-align: center; }',
  ':is(.whatsappbutton-look-pill, .whatsappbutton-look-wide) .btn { min-block-size: 56px; font-size: 1.1rem; }',
  '.whatsappbutton-look-pill .btn { padding-inline: 2rem; border-radius: 999px; box-shadow: var(--shadow-card); }',
  '.whatsappbutton-look-wide .btn { display: flex; }',

  // DataTable: lines between the rows only, or a head in the brand color with every second row shaded
  '.datatable-look-lines :is(th, td) { border: 0; border-block-end: 1px solid color-mix(in srgb, currentColor 25%, transparent); }',
  '.datatable-look-lines thead th { border-block-end: 2px solid currentColor; }',
  '.datatable-look-striped :is(th, td) { border-inline: 0; }',
  `.datatable-look-striped thead th { background: var(--color-primary); color: var(--color-on-primary); border-color: ${MARK}; }`,
  '.datatable-look-striped tbody tr:nth-child(even) { background: var(--color-surface); }',

  // Accordion: lines instead of boxes, or two boxes beside each other
  '.accordion-look-lines details { background: none; border: 0; border-block-end: 1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius: 0; margin: 0; padding-inline: 0; }',
  '.accordion-look-lines summary { justify-content: space-between; gap: 1rem; font-size: 1.1rem; }',
  `.accordion-look-lines summary::after { ${sign('+')} flex: none; font-size: 1.5rem; font-weight: 400; line-height: 1; }`,
  `.accordion-look-lines details[open] summary::after { ${sign('\\2212')} }`,
  `.accordion-look-columns details { border-block-start: 3px solid var(--color-primary); }`,
  `${WIDE} { .accordion-look-columns > .container { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; align-items: start; } .accordion-look-columns h2 { grid-column: 1 / -1; margin: 0; } .accordion-look-columns details { margin: 0; } }`,

  // Tabs: words with a line under the open one, or tabs on top of a card
  '.tabs-look-underline .tabs-list { gap: 0 1.5rem; padding-block-end: 0; border-block-end-color: color-mix(in srgb, currentColor 30%, transparent); }',
  '.tabs-look-underline .tab-btn { background: none; border: 0; border-block-end: 3px solid transparent; border-radius: 0; padding-inline: 0.25rem; color: inherit; font-weight: 600; }',
  `.tabs-look-underline .tab-btn[aria-selected="true"] { background: none; border-block-end-color: ${MARK}; color: inherit; }`,
  '.tabs-look-folder .tabs-list { gap: 0.25rem; margin-block-end: 0; border: 0; padding-block-end: 0; }',
  '.tabs-look-folder .tab-btn { background: none; border: 1px solid transparent; border-block-end: 0; border-radius: var(--radius-md) var(--radius-md) 0 0; color: inherit; }',
  '.tabs-look-folder .tab-btn[aria-selected="true"] { background: var(--color-surface); border-color: var(--color-border); border-block-start: 3px solid var(--color-primary); font-weight: 600; }',
  // with the user's own colors every line would show, so the tabs that are not open lose theirs
  '@media (forced-colors: active) { :is(.tabs-look-underline, .tabs-look-folder) .tab-btn:not([aria-selected="true"]) { border-color: Canvas; } }',
  `.tabs-look-folder .tab-panel { ${BOX} border-radius: var(--radius-md); border-start-start-radius: 0; padding: 1.25rem; }`,

  // ArticleBody: a narrow column that is easy to read, or the headline beside the text
  '.articlebody-look-reading > * { max-inline-size: 42rem; margin-inline: auto; }',
  '.articlebody-look-reading header { text-align: center; margin-block-end: 1.5rem; }',
  '.articlebody-look-reading .prose { font-size: 1.1rem; line-height: 1.8; }',
  ':is(.articlebody-look-reading, .articlebody-look-side) .article-cover { border-radius: var(--radius-lg); }',
  `.articlebody-look-side header { border-inline-start: 4px solid ${MARK}; padding-inline-start: 1rem; margin-block-end: 1rem; }`,
  `${WIDE} { .articlebody-look-side { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); grid-template-rows: auto 1fr; column-gap: 3rem; align-items: start; } .articlebody-look-side > * { grid-column: 1; } .articlebody-look-side .prose { grid-column: 2; grid-row: 1 / span 2; } .articlebody-look-side .prose > :first-child { margin-block-start: 0; } }`,

  // AboutStory: the picture beside the words, or all of it in the middle of a panel
  '.aboutstory-look-side .lead { font-size: 1.2rem; font-weight: 600; }',
  ':is(.aboutstory-look-side, .aboutstory-look-panel) .about-img { inline-size: 100%; border-radius: var(--radius-lg); object-fit: cover; }',
  `${WIDE} { .aboutstory-look-side { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: auto auto 1fr; column-gap: 3rem; align-items: start; } .aboutstory-look-side > * { grid-column: 1; } .aboutstory-look-side .about-img, .aboutstory-look-side:not(:has(.about-img)) .prose { grid-column: 2; grid-row: 1 / span 3; } }`,
  `.aboutstory-look-panel { ${BOX} border-radius: var(--radius-lg); padding-inline: clamp(1rem, 6vw, 4rem); box-shadow: var(--shadow-card); }`,
  '.aboutstory-look-panel :is(h2, .lead) { text-align: center; }',
  '.aboutstory-look-panel :is(.lead, .about-img, .prose) { max-inline-size: 42rem; margin-inline: auto; }',

  // CookieNotice: a card, or a band in the brand color
  ':is(.cookienotice-look-card, .cookienotice-look-band) p { margin: 0; }',
  `.cookienotice-look-card { inline-size: calc(100% - 2rem); max-inline-size: 40rem; ${BOX} border-radius: var(--radius-md); padding: 1rem 1.25rem; box-shadow: var(--shadow-card); color: var(--color-text); }`,
  '.cookienotice-look-band { max-inline-size: none; background: var(--color-primary); color: var(--color-on-primary); padding-block: 0.75rem; text-align: center; }',

  // AiDisclosureBadge: a small label, or a note with a line beside it
  `.aidisclosurebadge-look-pill span { display: inline-block; padding: 0.25rem 0.85rem; ${BOX} border-radius: 999px; color: var(--color-text); font-size: 0.85rem; }`,
  `.aidisclosurebadge-look-note span { display: block; padding: 0.75rem 1rem; background: var(--color-surface); border-inline-start: 4px solid var(--color-primary); color: var(--color-text); }`,

  // LegalDocument: a narrow column that is easy to read, or a sheet of paper
  '.legaldocument-look-reading > * { max-inline-size: 46rem; margin-inline: auto; }',
  '.legaldocument-look-reading .disclaimer { border-inline-start: 4px solid color-mix(in srgb, currentColor 45%, transparent); padding-inline-start: 1rem; }',
  '.legaldocument-look-reading .prose { line-height: 1.8; }',
  `.legaldocument-look-paper { max-inline-size: 56rem; ${BOX} padding-inline: clamp(1.25rem, 7vw, 5rem); box-shadow: var(--shadow-card); }`,
  '.legaldocument-look-paper h1 { text-align: center; }',

  // ShareBar: buttons in the brand color, or plain words in the middle
  `.sharebar-look-filled .share-link { background: var(--color-primary); border-color: ${MARK}; border-radius: var(--radius-md); color: var(--color-on-primary); font-weight: 600; }`,
  `.sharebar-look-filled .share-link:hover { border-color: ${MARK}; color: var(--color-on-primary); text-decoration: underline; }`,
  '.sharebar-look-text .share-inner { justify-content: center; }',
  '.sharebar-look-text .share-link, .sharebar-look-text .share-link:hover { background: none; border: 0; padding-inline: 0.25rem; color: inherit; text-decoration: underline; text-underline-offset: 0.25em; }',

  // UtilityMessage: on a card, or from the start of the line beside a thick rule
  `.utilitymessage-look-card > .container { inline-size: calc(100% - 2rem); max-inline-size: 40rem; ${BOX} border-radius: var(--radius-lg); padding: clamp(1.5rem, 6vw, 3rem) clamp(1rem, 5vw, 2.5rem); box-shadow: var(--shadow-card); }`,
  `.utilitymessage-look-start > .container { inline-size: calc(100% - 2rem); max-inline-size: 48rem; border-inline-start: 6px solid ${MARK}; padding-inline-start: clamp(1rem, 4vw, 2rem); text-align: start; }`,
  '.utilitymessage-look-start .utility-actions { justify-content: flex-start; }',
]
