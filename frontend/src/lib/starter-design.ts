export const STARTER_DESIGN_ID = 'first-edit';

/** A small, native canvas document for first-time users; it needs no AI service or marketplace request. */
export function createStarterDesign(): Record<string, unknown> {
  return {
    schema_version: 1,
    text_style_schema_version: 1,
    width: 1200,
    height: 1200,
    background: '#F8FAFC',
    objects: [
      {
        type: 'rect', name: 'Accent panel', left: 70, top: 70, width: 1060, height: 1060,
        rx: 28, fill: '#EEF4FF', stroke: '#D1E0FF', strokeWidth: 2,
      },
      {
        type: 'i-text', name: 'Starter title', text: 'Your first design', left: 150, top: 210,
        fontFamily: 'Arial', fontSize: 64, fontWeight: 700, fill: '#173B75',
        text_style: {
          schema_version: 1, font_family: 'Arial', font_size_px: 64, font_weight: 700,
          font_style: 'normal', text_align: 'left', line_height: 1.16, letter_spacing: 0,
          direction: 'ltr', underline: false, linethrough: false, overline: false,
        },
      },
      {
        type: 'i-text', name: 'Starter instructions',
        text: 'Select text to edit it. Add shapes, then export an editable SVG.',
        left: 154, top: 315, fontFamily: 'Arial', fontSize: 28, fill: '#344054',
      },
      {
        type: 'circle', name: 'Editable accent', left: 150, top: 465, radius: 54,
        fill: '#1570EF', stroke: '#175CD3', strokeWidth: 2,
      },
    ],
    metadata: { source: 'bundled-starter-template', editable: true },
  };
}
