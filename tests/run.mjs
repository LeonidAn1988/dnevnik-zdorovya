/**
 * Прогон тестов: собирает нужные модули из TypeScript в tests/build и запускает наборы.
 *   npm test
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const testsDir = dirname(fileURLToPath(import.meta.url))
const root = join(testsDir, '..')
const buildDir = join(testsDir, 'build')

rmSync(buildDir, { recursive: true, force: true })
mkdirSync(buildDir, { recursive: true })

// Один бандл на все наборы: реестр платформы хранит состояние в модуле,
// и при раздельных бандлах установленная платформа была бы не видна.
execFileSync(
  'npx',
  [
    'esbuild',
    'tests/api.ts',
    '--bundle',
    '--format=esm',
    '--external:fake-indexeddb',
    `--outfile=${join(buildDir, 'api.mjs')}`,
    '--log-level=error',
  ],
  { cwd: root, stdio: 'inherit' },
)

const suites = [
  ['Орбита · ввод давления и сахара подряд', await import('./orbit-entry.test.mjs')],
  ['Аптечка, покупки и сроки годности', await import('./cabinet-integrity.test.mjs')],
  ['Сохранение настроек из нескольких вкладок', await import('./settings-transaction.test.mjs')],
  ['Изменение курса с проверкой исходной версии', await import('./course-transaction.test.mjs')],
  ['Атомарное восстановление и фото', await import('./restore-atomic.test.mjs')],
  ['Регрессии полного аудита 18 октября', await import('./total-audit-fixes.test.mjs')],
  ['Атомарное семейное слияние', await import('./family-atomic-merge.test.mjs')],
  ['Атомарная принадлежность семейного дневника', await import('./family-identity-transaction.test.mjs')],
  ['Отказ записи препарата и курса', await import('./storage-write-failure.test.mjs')],
  ['Этапы, единицы, таймеры и предупреждения', await import('./evolution.test.mjs')],
  ['Разбор записи прибора (сверка с omblepy)', await import('./parse-record.test.mjs')],
  ['AiDEX X: импорт истории Juggluco', await import('./cgm-history.test.mjs')],
  ['CGM: миграция и чтение архива', await import('./cgm-archive.test.mjs')],
  ['CGM: показатели, покрытие и пригодность периода', await import('./cgm-metrics.test.mjs')],
  ['CGM: календарь, график и CSV', await import('./cgm-report.test.mjs')],
  ['CGM: суточный профиль и квантили', await import('./cgm-daily-profile.test.mjs')],
  ['CGM: технические состояния источника', await import('./cgm-source-state.test.mjs')],
  ['CGM: перерывы в поступлении данных', await import('./cgm-source-monitor.test.mjs')],
  ['CGM: моделирование пороговых предупреждений', await import('./cgm-threshold-policy.test.mjs')],
  ['CGM: сверка источника с локальным архивом', await import('./cgm-compare-source.test.mjs')],
  ['CGM: демонстрация синхронизации LinX', await import('./cgm-demo.test.mjs')],
  ['Экспорт и импорт файлов', await import('./io.test.mjs')],
  ['Курс приёма отдельно от коробки', await import('./regimen.test.mjs')],
  ['Аптечка как инвентарь: поиск и категории', await import('./cabinet.test.mjs')],
  ['Анализы: сроки, напоминания и бюджет', await import('./labs.test.mjs')],
  ['Обновление без магазина', await import('./update.test.mjs')],
  ['Цепочка пометок внимания', await import('./attention.test.mjs')],
  ['Перевод часов: сутки по 23 и по 25 часов', await import('./dst.test.mjs')],
  ['Оценка без подписи — это оценка приложения', await import('./disclaimer.test.mjs')],
  ['Тёмная тема в двух местах', await import('./theme.test.mjs')],
  ['Хуки до раннего возврата', await import('./hooks.test.mjs')],
  ['Находки аудита', await import('./audit.test.mjs')],
  ['Исправления полного ревью', await import('./review-fixes.test.mjs')],
  ['Миграция хранилища с версии 1 на версию 2', await import('./migration.test.mjs')],
  ['Профиль глюкометра (пакеты по спецификации)', await import('./glucose-profile.test.mjs')],
  ['Повторная выгрузка глюкометра в семье', await import('./glucose-import.test.mjs')],
  ['Сохранность дневника', await import('./backup.test.mjs')],
  ['Аптечка: остатки и сроки', await import('./medicines.test.mjs')],
  ['Память прибора', await import('./memory.test.mjs')],
  ['Одно вещество в двух коробках', await import('./duplicates.test.mjs')],
  ['Молчание в чужом дневнике', await import('./silence.test.mjs')],
  ['Памятка на холодильник', await import('./memo.test.mjs')],
  ['Дневник по дням для врача', await import('./diary.test.mjs')],
  ['События и сравнение до/после', await import('./events.test.mjs')],
  ['Расписание измерений и курс', await import('./course.test.mjs')],
  ['Ритм приёма: не каждый день', await import('./rhythm.test.mjs')],
  ['Единицы измерения по форме выпуска', await import('./units.test.mjs')],
  ['Гайд-курс по приложению', await import('./tour.test.mjs')],
  ['Справочник лекарств', await import('./drugs.test.mjs')],
  ['Расписание в календарь', await import('./calendar.test.mjs')],
  ['Напоминания о приёме', await import('./reminders.test.mjs')],
  ['Шифрование копии', await import('./crypto.test.mjs')],
  ['Люди в дневнике', await import('./people.test.mjs')],
  ['Объединение людей', await import('./merge-people.test.mjs')],
  ['Стек экранов', await import('./nav.test.mjs')],
  ['Правила настроек', await import('./settings.test.mjs')],
  ['Режимы интерфейса и совместимость настроек', await import('./interface-style.test.mjs')],
  ['Слияние дневников', await import('./merge.test.mjs')],
  ['Аптеки', await import('./pharmacies.test.mjs')],
  ['Пороги давления и сахара', await import('./classify.test.mjs')],
  ['Независимый аудит чисел', await import('./numeric-audit.test.mjs')],
  ['Таймер сахара', await import('./glucose-timers.test.mjs')],
  ['Статистика для отчёта', await import('./stats.test.mjs')],
  ['Схема приёма', await import('./plan.test.mjs')],
  ['Яндекс.Диск', await import('./yandex.test.mjs')],
  ['Следы удалений', await import('./tombstones.test.mjs')],
  ['Свёрнутая история приёма', await import('./history.test.mjs')],
  ['История изменений', await import('./changelog.test.mjs')],
  ['Переносимость ядра', await import('./portability.test.mjs')],
]

let failures = 0
for (const [name, suite] of suites) {
  console.log(`\n${name}`)
  failures += await suite.run()
}

rmSync(buildDir, { recursive: true, force: true })

console.log(failures === 0 ? '\nВсе тесты пройдены.\n' : `\nПРОВАЛЕНО ПРОВЕРОК: ${failures}\n`)
process.exit(failures === 0 ? 0 : 1)
