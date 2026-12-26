/**
 * Где человек находится в приложении — стек экранов.
 *
 * До 0.8.0 состояние навигации было одно: какая вкладка открыта. Всё, что
 * открывалось поверх — карточка препарата, форма, шаг знакомства, — жило в
 * состоянии самого экрана и снаружи не существовало. Аппаратная «Назад» на
 * Android поэтому сворачивала приложение из любого места: возвращаться, с её
 * точки зрения, было некуда.
 *
 * Теперь глубина — общее знание приложения. Правило одно, и его можно сказать
 * вслух: **«Назад» закрывает то, что открылось поверх; когда поверх ничего нет
 * — сворачивает приложение.** Из этого следует и поведение экранной кнопки «К
 * настройкам»: она снимает ровно один узел, как и системная. Двух разных
 * ответов на «назад» в приложении быть не должно — человек, у которого кнопка
 * иногда убивает приложение, перестаёт ей пользоваться везде.
 *
 * Модель чистая: ни `window`, ни `document`. Так требует
 * `tests/portability.test.mjs`, и не зря — история браузера есть только в вебе,
 * а на Android её вести нельзя (см. `src/platform/capacitor/nav.ts`).
 */

/** Узел стека. Первый всегда `tab`, остальные — то, что открылось поверх. */
export type Node =
  | { kind: 'tab'; tab: string; fromToday?: boolean }
  /** Подэкран настроек: экран, люди, нормы, напоминания, копия, о приложении. */
  | { kind: 'sub'; sub: string }
  /** null открывает локальный черновик, у которого ещё нет профиля. */
  | { kind: 'person'; id: string | null }
  /**
   * Карточка препарата в аптечке.
   *
   * `edit: 'left'` — открыть сразу с полем остатка: из «Заканчивается» и
   * «Купить» приходят именно за этим, и лишнее касание по кнопке «Поправить
   * остаток» на пустом месте здесь ни к чему.
   */
  | { kind: 'card'; id: string; edit?: 'left' }
  /** Форма препарата: `null` — новый. */
  | { kind: 'form'; id: string | null }
  /**
   * Курс приёма: `null` — новый.
   *
   * `medicineId` — препарат, выбранный заранее: с карточки курс заводят на
   * неё, и спрашивать о том, что человек только что смотрел, незачем.
   */
  | { kind: 'regimen'; id: string | null; medicineId?: string | null; repeatFromId?: string; personId?: string; returnTo?: 'overview' | 'intake'; guided?: boolean }
  /** Adding stock without leaving an unfinished course. */
  | { kind: 'courseMedicine'; name: string }
  | { kind: 'courseReview' }
  /** Шаг знакомства. */
  | { kind: 'step'; step: number }

export type Stack = readonly Node[]

export const rootStack = (tab: string): Stack => [{ kind: 'tab', tab }]

/** Нижняя вкладка или раздел из шапки — всегда дно стека. */
export function tabOf(stack: Stack): string {
  const дно = stack[0]
  return дно && дно.kind === 'tab' ? дно.tab : ''
}

/** Верхний узел: то, что человек видит. */
export const topOf = (stack: Stack): Node | null => stack[stack.length - 1] ?? null

export const push = (stack: Stack, node: Node): Stack => [...stack, node]

/**
 * Снять уровень. `null` — снимать нечего, и это не ошибка: платформа в этом
 * случае сворачивает приложение, а не закрывает его. Свёрнутое открывается
 * мгновенно и с того же места.
 */
export function pop(stack: Stack): Stack | null {
  if (stack.length > 1) return stack.slice(0, -1)
  return fromToday(stack) ? rootStack('overview') : null
}

// Quick entry stays the current tab in the navigation bar. Back should
// still return to the exact action that opened it, including on Android.
function fromToday(stack: Stack): boolean {
  return stack[0]?.kind === 'tab' && stack[0].fromToday === true
}

/** Заменить верхний узел, не меняя глубины: шаг знакомства, другой человек. */
export function replaceTop(stack: Stack, node: Node): Stack {
  return stack.length > 1 ? [...stack.slice(0, -1), node] : [...stack, node]
}

/** Глубина сверх вкладки: сколько раз «Назад» сработает, прежде чем свернуть. */
export const depthOf = (stack: Stack): number => Math.max(0, stack.length - 1) + (fromToday(stack) ? 1 : 0)

/**
 * Нажали по вкладке.
 *
 * Если человек ушёл вглубь, нажатие возвращает к корню раздела: так ведут себя
 * нижние панели в iOS и Android, и тот, кто зашёл вглубь, жмёт именно сюда.
 * Если он уже на корне своей вкладки, навигации не происходит — экрану уходит
 * сигнал вернуться в начало («к сегодня» в ленте дней), это его состояние, а
 * не адрес.
 */
export function tapTab(stack: Stack, tab: string): { stack: Stack; toRoot: boolean } {
  if (tabOf(stack) !== tab || stack.length > 1) return { stack: rootStack(tab), toRoot: false }
  return { stack, toRoot: true }
}

/**
 * Строка из настроек или чужой копии вкладкой не считается, пока не доказано.
 *
 * `startTab` объявлен обычной строкой и раньше приводился к типу вкладки на
 * веру. Значение из копии, снятой другой версией, попадало в состояние как
 * есть, и приложение открывалось на несуществующем разделе.
 */
export function toTab(value: unknown, allowed: readonly string[]): string | null {
  return typeof value === 'string' && allowed.includes(value) ? value : null
}

/**
 * Путь для проверок: `settings/backup`, `cabinet/card/form`.
 *
 * Идентификаторы не выводим — по ним нельзя судить о навигации, а в снимок
 * попадали бы чужие данные. Проверки в браузере и на приборе читают этот
 * атрибут вместо текста экрана: текст врёт, когда содержимое свёрнуто.
 */
export function pathOf(stack: Stack): string {
  return stack
    .map((node) => (node.kind === 'tab' ? node.tab : node.kind === 'sub' ? node.sub : node.kind))
    .join('/')
}

/**
 * Убрать со стека то, чего больше нет: удалённого человека, недоступный
 * подэкран, пропавшую коробку. Возвращает тот же объект, если чистить нечего, —
 * вызывающему достаточно сравнить ссылки.
 */
export function prune(stack: Stack, exists: (node: Node) => boolean): Stack {
  const конец = stack.findIndex((node, i) => i > 0 && !exists(node))
  return конец === -1 ? stack : stack.slice(0, конец)
}

/**
 * Разделы из шапки: ключ, подпись и якорь для гайд-курса.
 *
 * Живут здесь, а не в `App.tsx`, по одной причине: рассказ о них — в курсе
 * (`logic/tour.ts`), и пока эти два списка были порознь, они разошлись молча.
 * Кнопок стало четыре, а курс продолжал говорить «Три кнопки сверху», и
 * заметил это владелец, а не тест. Теперь подписи одни на оба места.
 *
 * Значки остаются в `App.tsx`: это разметка, и в модуле без DOM ей не место.
 */
export const TOOL_ITEMS: { key: string; label: string; tour?: string }[] = [
  { key: 'sync', label: 'Прибор' },
  { key: 'report', label: 'Отчёт' },
  { key: 'settings', label: 'Настройки' },
  // Якорь только здесь: на эту кнопку показывает последний шаг базового курса.
  // Остальным трём якоря не нужны — их шаг обводит весь ряд разом, а мёртвая
  // разметка это та же мёртвая строка кода, и сторож ниже её находит.
  { key: 'guide', label: 'Справка', tour: 'tool-guide' },
]

/** Подписи кнопок шапки через запятую — для текста шага курса. */
export function toolLabels(): string[] {
  return TOOL_ITEMS.map((item) => item.label)
}
