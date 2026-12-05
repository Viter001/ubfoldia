import type { Command, Page } from '../core/project';
import { DurationField, TransitionSelect } from './EffectControls';
import { Field } from './RibbonControls';

/**
 * Right inspector: the single 「页面与转场」 tab holding the page name, background and the
 * existing (not yet upgraded) transition form. Layer basics live in the 「图层」 panel so the
 * retired 「图层属性」/「转场」 tabs never need their own inspector.
 */
export function PageInspector({
  page,
  onCommand,
}: {
  page: Page;
  onCommand: (command: Command) => void;
}) {
  return (
    <aside className="inspector">
      <div className="panel-title">页面与转场</div>
      <Field
        label="页面名称"
        value={page.name}
        onChange={(name) => onCommand({ type: 'page.patch', pageId: page.id, patch: { name } })}
      />
      <Field
        label="背景颜色"
        type="color"
        value={page.background}
        onChange={(background) =>
          onCommand({ type: 'page.patch', pageId: page.id, patch: { background } })
        }
      />
      <TransitionSelect
        value={page.transition.type}
        onChange={(type) =>
          onCommand({
            type: 'page.patch',
            pageId: page.id,
            patch: { transition: { ...page.transition, type } },
          })
        }
      />
      {page.transition.type === 'fade' && (
        <DurationField
          value={page.transition.duration}
          onChange={(duration) =>
            onCommand({
              type: 'page.patch',
              pageId: page.id,
              patch: { transition: { ...page.transition, duration } },
            })
          }
        />
      )}
    </aside>
  );
}
