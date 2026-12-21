import { describe, expect, it } from 'vitest';
import { EditorCommandBus, ReplaceDocumentCommand } from './editor-command-bus';

type Doc = {
  schema_version: number;
  objects: Array<{ id: string; left: number; top: number; fill: string }>;
  plugin_metadata: { preserved: boolean; tags: string[] };
};

const initial: Doc = {
  schema_version: 1,
  objects: [{ id: 'shape-1', left: 12, top: 34, fill: '#123456' }],
  plugin_metadata: { preserved: true, tags: ['original', 'editable'] },
};

const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 0x1_0000_0000;
};

describe('EditorCommandBus', () => {
  it('restores the exact document for randomized edit, undo and redo sequences', () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const next = random(seed);
      const bus = new EditorCommandBus<Doc>(initial, 512);
      const states = [structuredClone(initial)];
      let cursor = 0;

      for (let step = 0; step < 100; step += 1) {
        const action = next();
        if (action < 0.68) {
          const current = bus.current;
          const edited: Doc = {
            ...current,
            objects: current.objects.map(object => ({
              ...object,
              left: Math.floor(next() * 2000),
              top: Math.floor(next() * 1200),
              fill: `#${Math.floor(next() * 0xffffff).toString(16).padStart(6, '0')}`,
            })),
            plugin_metadata: { ...current.plugin_metadata, tags: [...current.plugin_metadata.tags, `s${seed}e${step}`] },
          };
          bus.execute(new ReplaceDocumentCommand(edited, 'Random edit'));
          states.splice(cursor + 1);
          states.push(structuredClone(edited));
          cursor += 1;
        } else if (action < 0.84) {
          const undone = bus.undo();
          if (cursor > 0) {
            cursor -= 1;
            expect(undone).toEqual(states[cursor]);
          } else expect(undone).toBeNull();
        } else {
          const redone = bus.redo();
          if (cursor < states.length - 1) {
            cursor += 1;
            expect(redone).toEqual(states[cursor]);
          } else expect(redone).toBeNull();
        }
        expect(bus.current).toEqual(states[cursor]);
      }

      const final = structuredClone(states[states.length - 1]);
      while (bus.canUndo) bus.undo();
      expect(bus.current).toEqual(initial);
      while (bus.canRedo) bus.redo();
      expect(bus.current).toEqual(final);
    }
  });

  it('clears redo history after a new edit and enforces the history bound', () => {
    const bus = new EditorCommandBus({ value: 0 }, 2);
    bus.execute(new ReplaceDocumentCommand({ value: 1 }));
    bus.execute(new ReplaceDocumentCommand({ value: 2 }));
    bus.execute(new ReplaceDocumentCommand({ value: 3 }));
    expect(bus.undo()).toEqual({ value: 2 });
    bus.execute(new ReplaceDocumentCommand({ value: 9 }));
    expect(bus.canRedo).toBe(false);
    expect(bus.current).toEqual({ value: 9 });
  });
});
