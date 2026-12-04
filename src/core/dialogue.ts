import type { DialogueStyle, PageDialogue } from './project';

export const DEFAULT_DIALOGUE_STYLE: DialogueStyle = {
  id: 'default-dialogue-style',
  name: '经典深色',
  boxRect: { x: 0.08, y: 0.69, width: 0.84, height: 0.26 },
  backgroundColor: '#15191aeb',
  borderColor: '#bac7bb',
  borderWidth: 2,
  borderRadius: 10,
  padding: { x: 24, y: 16 },
  textColor: '#f1eee8',
  speakerColor: '#c7e0be',
  fontSize: 24,
  lineHeight: 1.5,
  charsPerSecond: 32,
  choiceLayout: 'stack',
  choiceBgColor: '#2c3935',
  choiceTextColor: '#f4f1e8',
  choiceBorderColor: '#788d7e',
};

export function dialogueStyleFor(
  dialogue: Pick<PageDialogue, 'styleId'> | undefined,
  styles: readonly DialogueStyle[],
): DialogueStyle {
  return (
    (dialogue?.styleId === undefined
      ? styles[0]
      : styles.find(({ id }) => id === dialogue.styleId)) ?? DEFAULT_DIALOGUE_STYLE
  );
}

export function typewriterDelay(character: string, speed: number): number {
  if (speed <= 0) return 0;
  const pause = /[。！？.!?…]/u.test(character) ? 3 : /[，、；：,;:]/u.test(character) ? 2 : 1;
  return (1000 / speed) * pause;
}
