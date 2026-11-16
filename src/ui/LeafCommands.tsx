import { createContext, useContext } from 'react';
export const LeafCommands = createContext<{
  split: (direction: 'right' | 'down') => void;
  close: () => void;
} | null>(null);
export function LeafMenuItems({
  kind,
  dismiss,
  label = '关闭面板',
}: {
  kind: 'split' | 'close';
  dismiss: () => void;
  label?: string;
}) {
  const actions = useContext(LeafCommands);
  if (!actions) return null;
  if (kind === 'close')
    return (
      <button
        type="button"
        onClick={() => {
          dismiss();
          actions.close();
        }}
      >
        {label}
      </button>
    );
  return (
    <>
      {(['right', 'down'] as const).map((dir) => (
        <button
          type="button"
          key={dir}
          onClick={() => {
            dismiss();
            actions.split(dir);
          }}
        >
          {dir === 'right' ? '左右拆分' : '上下拆分'}
        </button>
      ))}
    </>
  );
}
