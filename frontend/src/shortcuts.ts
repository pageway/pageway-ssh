export type ShortcutAction = 'copy' | 'paste';
export type Shortcuts = Record<ShortcutAction, string>;
export const defaultShortcuts: Shortcuts = { copy: 'Control+Insert', paste: 'Shift+Insert' };

export function shortcutFromEvent(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>): string {
  const key = event.code.startsWith('Key') ? event.code.slice(3)
    : event.code.startsWith('Digit') ? event.code.slice(5) : event.code;
  if (!key || ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(key)) return '';
  return [event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta', key].filter(Boolean).join('+');
}

export function shortcutError(shortcuts: Shortcuts): string | null {
  const used = new Set<string>(['Control+C', 'Control+V']);
  for (const action of ['copy', 'paste'] as const) {
    const combo = shortcuts[action];
    if (!combo) continue;
    if (!/^(?:(?:Control|Alt|Shift|Meta)\+)+(?:[A-Z0-9]|Insert|Delete|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|F\d{1,2})$/.test(combo)) return combo;
    const parts = combo.split('+');
    const key = parts.at(-1)!;
    const modifiers = parts.slice(0, -1);
    if (new Set(modifiers).size !== modifiers.length || modifiers.includes('Meta') || modifiers.includes('Alt')) return combo;
    if (key.startsWith('F') || key.startsWith('Arrow') || ['Delete', 'Home', 'End', 'PageUp', 'PageDown'].includes(key)) return combo;
    if (modifiers.length === 1 && modifiers[0] === 'Shift' && key !== 'Insert') return combo;
    if (modifiers.includes('Control') && key !== 'Insert') {
      const blocked = modifiers.includes('Shift') ? 'ABCDEFGHIJKLMNOPQRSTUVWY' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      if (blocked.includes(key) || /^[0-9]$/.test(key)) return combo;
    }
    if (used.has(combo)) return combo;
    used.add(combo);
  }
  return null;
}

export function shortcutLabel(combo: string): string {
  return combo.replace('Control', 'Ctrl');
}
