import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  applyBindings,
  conflictsFor,
  displayKey,
  getBindings,
  getShortcutSnapshot,
  isBindable,
  normalizeKey,
  resetAllShortcuts,
  shortcuts,
  subscribeShortcuts,
  type ShortcutScope,
} from './shortcuts';

type Capture = { kind: 'find' } | { kind: 'record'; id: string; slot: number };
type Conflict = { id: string; desired: (string | null)[]; owners: readonly string[] };

const scopeNames: Record<ShortcutScope, string> = {
  global: '整个工作台',
  'mode:flow': '流程编排模式',
  'mode:page': '页面编辑模式',
  'mode:preview': '阅读预览模式',
  'panel:flow-canvas': '流程画布',
  'panel:page-canvas': '页面画布',
  'panel:page-timeline': '页内时间线',
  'panel:effect-controls': '效果控件',
};

function fixedKeys(keys: readonly (string | null)[], match: string | null) {
  // On a reverse lookup the exact chord takes precedence over the family summary.
  if (match && keys.includes(match)) return displayKey(match);
  const bound = keys.filter((key): key is string => key !== null);
  const base = bound.filter((key) => !key.includes('Shift+'));
  if (base.length < bound.length && base.every((key) => key.includes('Arrow'))) {
    return base.map(displayKey).join(' / ') + ' · Shift 大步长';
  }
  return bound.map(displayKey).join(' / ');
}

export function ShortcutSettings() {
  useSyncExternalStore(subscribeShortcuts, getShortcutSnapshot, getShortcutSnapshot);
  const root = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [lookup, setLookup] = useState<string | null>(null);
  const [capture, setCapture] = useState<Capture | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [notice, setNotice] = useState('');

  const propose = useCallback((id: string, desired: (string | null)[]) => {
    setNotice('');
    setCapture(null);
    const owners = conflictsFor(id, desired);
    if (owners.length) {
      setConflict({ id, desired, owners });
    } else if (!applyBindings(id, desired)) {
      setNotice('此键位组合无法保存，请重新录入。');
    }
  }, []);

  useEffect(() => {
    const doc = root.current?.ownerDocument;
    if (!doc || (!capture && !conflict)) return;
    function onKey(event: KeyboardEvent) {
      if (conflict && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        if (capture?.kind === 'find') setLookup(null);
        setCapture(null);
        setConflict(null);
        setNotice('');
        return;
      }
      if (!capture || event.repeat) return;
      const key = normalizeKey(event);
      if (capture.kind === 'find') {
        if (key) setLookup(key);
        return;
      }
      if (!key || !isBindable(key)) {
        setNotice('请使用非系统保留的键，组合键还需按下一个主键。');
        return;
      }
      const slots = [...getBindings(capture.id)];
      if (slots.some((value, index) => index !== capture.slot && value === key)) {
        setNotice('这个动作的另一键位已使用该组合。');
        return;
      }
      slots[capture.slot] = key;
      propose(capture.id, slots);
    }
    doc.addEventListener('keydown', onKey, true);
    return () => doc.removeEventListener('keydown', onKey, true);
  }, [capture, conflict, propose]);

  function clearSearch() {
    setCapture(null);
    setLookup(null);
    setQuery('');
    setNotice('');
  }
  const needle = query.toLowerCase().replace(/\s/g, '');
  const visible = shortcuts.filter((action) => {
    const keys = getBindings(action.id);
    if (lookup) return keys.includes(lookup);
    const words = [
      action.label,
      action.label.replaceAll('选中', ''),
      action.group,
      scopeNames[action.scope],
      action.condition,
      ...keys.flatMap((k) => (k ? [k, displayKey(k)] : [])),
    ];
    return words.some((word) => word.toLowerCase().replace(/\s/g, '').includes(needle));
  });
  const groups = [...new Set(visible.map((action) => action.group))];
  const hasOverrides = shortcuts.some((item) => {
    if (!item.editable) return false;
    const keys = getBindings(item.id);
    return (
      keys.length !== item.defaults.length ||
      keys.some((key, index) => key !== item.defaults[index])
    );
  });
  const owners = conflict ? shortcuts.filter((action) => conflict.owners.includes(action.id)) : [];
  const protectedOwner = owners.some((action) => !action.editable);
  const recording = capture?.kind === 'record' ? capture : null;

  return (
    <div className="shortcut-settings" ref={root}>
      <div className="shortcut-toolbar">
        <input
          type="search"
          aria-label="搜索快捷键"
          placeholder="搜索动作、面板或按键"
          value={query}
          onFocus={() => {
            setCapture(null);
            setLookup(null);
            setConflict(null);
            setNotice('');
          }}
          onChange={(e) => {
            clearSearch();
            setQuery(e.target.value);
            setConflict(null);
          }}
        />
        <button
          type="button"
          aria-pressed={capture?.kind === 'find'}
          onClick={() => {
            const start = capture?.kind !== 'find';
            clearSearch();
            setConflict(null);
            if (start) setCapture({ kind: 'find' });
          }}
        >
          按键查找
        </button>
        {(capture?.kind === 'find' || lookup || query) && (
          <button type="button" onClick={clearSearch}>
            清除查找
          </button>
        )}
        <button
          type="button"
          className="shortcut-reset"
          disabled={!hasOverrides}
          onClick={() => {
            resetAllShortcuts();
            clearSearch();
            setConflict(null);
            setNotice('已恢复全部默认快捷键。');
          }}
        >
          全部恢复默认
        </button>
      </div>
      {capture?.kind === 'find' && (
        <div role="status" className="shortcut-message">
          {lookup ? '当前按键：' + displayKey(lookup) : '请按下要查找的键或组合键'} · Esc 退出查找
        </div>
      )}
      {recording && (
        <div role="status" className="shortcut-message">
          {shortcuts.find((item) => item.id === recording.id)?.label} · 请按下新的组合键，Esc 取消
          <button
            type="button"
            onClick={() => {
              const desired = [...getBindings(recording.id)];
              desired[recording.slot] = null;
              propose(recording.id, desired);
            }}
          >
            清空此键位
          </button>
        </div>
      )}
      {conflict && (
        <div role="alert" className="shortcut-message shortcut-conflict">
          <span>
            {protectedOwner ? '固定快捷键已占用' : '键位冲突'}：
            {owners.map((o) => o.label + '（' + scopeNames[o.scope] + '）').join('、')}
          </span>
          {!protectedOwner && (
            <button
              type="button"
              onClick={() => {
                const applied = applyBindings(conflict.id, conflict.desired, true);
                setConflict(null);
                setNotice(applied ? '已替换冲突键位。' : '键位已变更，请重新录入。');
              }}
            >
              替换并清空旧绑定
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setConflict(null);
              setNotice('');
            }}
          >
            取消
          </button>
        </div>
      )}
      {notice && (
        <div className="shortcut-message" role="status">
          {notice}
        </div>
      )}
      <div className="shortcut-scroll" aria-label="快捷键列表">
        <table className="shortcut-table">
          <colgroup>
            <col />
            <col />
            <col />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">动作</th>
              <th scope="col">当前按键</th>
              <th scope="col">生效条件</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group}>
              <tr className="shortcut-group">
                <th colSpan={4} scope="rowgroup">
                  {group}
                </th>
              </tr>
              {visible
                .filter((item) => item.group === group)
                .map((item) => {
                  const keys = getBindings(item.id);
                  const changed =
                    keys.length !== item.defaults.length ||
                    keys.some((key, i) => key !== item.defaults[i]);
                  return (
                    <tr key={item.id} data-shortcut={item.id}>
                      <th scope="row">{item.label}</th>
                      <td>
                        <div className="shortcut-slots">
                          {item.editable ? (
                            keys.map((key, slot) => (
                              <button
                                type="button"
                                key={slot}
                                aria-label={item.label + '，' + (slot === 0 ? '主键位' : '副键位')}
                                className={
                                  'shortcut-key' + (lookup && key === lookup ? ' matched' : '')
                                }
                                aria-pressed={recording?.id === item.id && recording.slot === slot}
                                onClick={() => {
                                  setConflict(null);
                                  setNotice('');
                                  setLookup(null);
                                  setCapture({ kind: 'record', id: item.id, slot });
                                }}
                              >
                                {key ? displayKey(key) : '未绑定'}
                              </button>
                            ))
                          ) : (
                            <kbd className={lookup ? 'matched' : ''}>{fixedKeys(keys, lookup)}</kbd>
                          )}
                        </div>
                      </td>
                      <td className="shortcut-condition">{item.condition}</td>
                      <td>
                        {!item.editable ? (
                          <small>只读</small>
                        ) : (
                          changed && (
                            <button
                              type="button"
                              className="shortcut-restore"
                              onClick={() => propose(item.id, [...item.defaults])}
                            >
                              恢复默认
                            </button>
                          )
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          ))}
        </table>
        {!visible.length && <p className="shortcut-empty">没有匹配的快捷键</p>}
      </div>
    </div>
  );
}
