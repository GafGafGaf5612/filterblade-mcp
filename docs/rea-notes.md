# REA / FilterBlade notes

Дата спайка: 2026-11-29
FilterBlade: `0.10.4a.2026.333.9`
Chrome: `158.0.8127.88`
Node для REA/спайка: `24.22.3`

## Что настроено

- REA подключён к OpenCode как MCP-сервер `rea`.
- REA skill установлен в `C:\Users\usser\.agents\skills\reverse-engineer-anything`.
- MCP-запись добавлена в `C:\Users\usser\.config\opencode\opencode.json`.
- Бэкап конфига: `C:\Users\usser\.config\opencode\opencode.json.rea.backup`.
- Текущая регистрация REA использует Node 24 из временной папки и npx-кэш. Для долгой жизни проекта это надо закрепить в постоянном месте (см. раздел «Стабилизация REA»).

## Запуск управляемого Chrome

Для спайка использовался фиксированный порт 9222 и профиль в проекте. В production-дизайне принято иначе:

- профиль: `%LOCALAPPDATA%\poe2-filter-agent\chrome-profile`;
- порт: `--remote-debugging-port=0`, фактический порт читается из `<profile>\DevToolsActivePort`;
- 9222 — только fallback для attach к уже запущенному Chrome.

Спайковый запуск:

```powershell
$profile = "E:\poefilter\.data\chrome-profile"
$chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"
Start-Process -FilePath $chrome -ArgumentList @(
  "--remote-debugging-port=9222",
  "--user-data-dir=$profile",
  "--no-first-run",
  "--no-default-browser-check",
  "https://www.filterblade.xyz/?game=Poe2"
)
```

Проверка CDP:

```powershell
(Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:9222/json/version").Content
(Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:9222/json/list").Content
```

Важно: в `/json/list` одновременно могут быть вкладка FilterBlade и popup OAuth на `pathofexile.com`. Выбирать нужно target, у которого URL начинается с `https://www.filterblade.xyz`, а не просто содержит `filterblade.xyz` (в URL OAuth есть `redirect_uri=https://www.filterblade.xyz`).

## Минимальный CDP-клиент

Спайк использовал `ws`/глобальный `WebSocket` и `Runtime.evaluate`:

```js
const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = targets.find(t => t.type === 'page' && t.url.startsWith('https://www.filterblade.xyz'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
// send Runtime.evaluate { expression, awaitPromise: true, returnByValue: true, userGesture: true }
```

Пример скрипта: `C:\Users\usser\AppData\Local\Temp\opencode\fb-spike\fb-cdp.js` (временный, не входит в проект).

## Авторизация

- Вход — через кнопку Login в FilterBlade и OAuth PoE.
- Токен хранится в `localStorage`:
  - `PoeOAuthToken_Profile+Filter2_Discr`
  - `PoeOAuthToken_Profile+Filter2_DiscrUserName`
  - `PoeOAuthToken_Profile+Filter2_DiscrUuid`
  - `PoeOAuthToken_Profile+Filter2_Discr_creationDate`
- Проверка: `PoeOAuthUtils.isLoggedIn()`, `PoeOAuthUtils.userName`.
- Токен не читать и не логировать. Для статуса достаточно `isLoggedIn()` и `userName`.
- Постоянный профиль Chrome сохраняет сессию между запусками. Если сессия истекла — человек входит заново.

## Загрузка save-файла

```js
const raw = fs.readFileSync('state/current.filterBladeSaveFile', 'utf8');
gFilterBlade.changeStorage.setCurrentlyActiveSaveState(null);
await gFilterBlade.fileSelectionHandler.handleCustomFile(raw, 'saveFile');
// ждать, пока gFilterBlade.changeStorage.isCurrentlyLoadingSaveState === false
```

`handleCustomFile` вызывает `loadSaveState`, который:
- читает `saveStateContent`;
- переключает game type;
- загружает базовый фильтр FilterBlade;
- применяет `changeGroups`;
- обновляет auto-save.

Если `getCurrentlyLoadedSaveState() !== null`, `loadSaveState` откажется загружать второй фильтр. Поэтому перед загрузкой сбрасываем `currentlyActiveSaveState` в `null` (внутренний, но проверенный путь).

## Экспорт всех строгостей

```js
const fh = gFilterBlade.fileSelectionHandler;
const levels = fh.getCurrentFilterObject().filterBranch.strictnessLevels;
const results = [];
for (const level of levels) {
  await fh.selectFilter('strictness', level);
  results.push({ name: level.name, text: gFilterBlade.filterData.compileFullText() });
}
// вернуть исходную строгость
```

Спайк подтвердил: 7 текстов байт-в-байт совпали с `asdasdascxzc_*.filter`.

## Правка правила

```js
const item = gFilterBlade.loggedGlobals.OptionBasedItems['Uniques Tier 1'];
const entry = FilterSearch.getEntryByItem_Default(item);
const ve = new VisualEditor(entry, [item], '');
ve.getValuesFromFilterEntry();
await ve.set_Value(0, 'rgb(255, 215, 0)'); // SetTextColor
```

`VisualEditor.set_Value`:
- обновляет filter entry;
- создаёт канонический `NormalChange` через `VisualElement.createChange`;
- пишет его в `changeStorage`;
- обновляет auto-save.

Индексы:

```js
[
  'SetTextColor',
  'SetBorderColor',
  'SetBackgroundColor',
  'SetFontSize',
  'PlayAlertSound',
  'ShowHide',
  'MinimapIcon',
  'PlayEffect',
  'DisableDropSound',
  'UsedEntryStyleCombi',
]
```

Проверено:

- `set_Value(0, 'rgb(255, 215, 0)')` → `SetTextColor`, сохраняется после reload saveState.
- `set_Value(5, 'Hide')` → `ShowHide`, сохраняется.

Не проверено в спайке: звук, эффект, иконка, `Disable`, кастомные правила, тир-листы.

## Открыть правило в интерфейсе

```js
const item = gFilterBlade.loggedGlobals.OptionBasedItems['Uniques Tier 1'];
const entry = FilterSearch.getEntryByItem_Default(item);
gFilterBlade.customizeTree.jumpToEntry(entry, item);
```

`jumpToEntry(entry, item)` переключает экран на кастомайзер и раскрывает нужное правило. Это путь для `fb_open({rule})`.

## Каталог правил

- `gFilterBlade.loggedGlobals.OptionBasedItems` — 501 правило.
- Ключ — имя, например `Uniques Tier 1`.
- `itemTag` — `uniques;t1`.
- `FilterSearch.getEntryByItem_Default(item)` → filter entry.
- `gFilterBlade.filterData.filterEntries` — 1271 entry.
- У entry есть `entryId`, `tierTagType`, `tierTagTier`, `getDisplayName()`, `getDynamicValue(...)`, `getFrozen()`.

Пример:

```js
const item = gFilterBlade.loggedGlobals.OptionBasedItems['Uniques Tier 1'];
const entry = FilterSearch.getEntryByItem_Default(item);
entry.entryId;          // 355
entry.tierTagType;      // uniques
entry.tierTagTier;      // t1
entry.getDynamicValue('SetTextColor'); // ['255','0','0','255']
```

## Облако и «My Filters»

Автоматической синхронизации изменений в аккаунт нет:

- `changeStorage.updateLocalStorage()` пишет только `localStorage['ChangeSave:0']`;
- `BackendFacade.sendRequest('profileSaveStates/create'|'edit', ...)` вызывается только явным сохранением в «My Filters».

Авторизация нужна для аккаунта, My Filters и PoE-синхронизации, но обычные правки в кастомайзере остаются локальными до явного save. В проекте My Filters входит в этап A и вызывается только явно.

Ключевые функции:

- `BackendFacade.getAllProfileSaveStates(callback, error, token, isPreset)` → `profileSaveStates/getAll`;
- `BackendFacade.getProfileSaveState(callback, error, ?, ?, save_state_name, isPreset, token)` → `profileSaveStates/get`;
- `ProfileSaveStateEditingUI.updateSaveState(saveState, isPreset, updateChanges)` → `profileSaveStates/create|edit`;
- `BackendFacade.prepareSaveStateForSending(saveState, updateChanges)` — сериализация для API;
- `ProfileSaveStateEditingUI.applySaveStateEdit(...)` — проверяет `uuid`, сравнивает с текущим saveState и вызывает `updateSaveState`;
- `profileSaveStateUI.saveStateDataList` — список сохранённых фильтров;
- `save_state_name`, `iteration_count`, `uuid`, `user_name`, `isNull`, `display_name`, `meta_json_string`, `saveStateContent`.

Для create нужен `isNull: true` и свободный `save_state_name`; для edit — существующий объект из `saveStateDataList` и совпадающий `iteration_count`.

## Тир-листы и кастомные правила

Ключевые объекты (точную карту методов надо снять отдельным spike):

- `gFilterBlade.filterData.tierListData` — `TierListContainer`;
- `TierListContainer.addEntryToTierList(tier, entry)`;
- `TierListContainer.removeFromTierList(tier, entry)`;
- `TierList.lockItem(baseType, locked, isPreset)`;
- `BaseTypeMatrixData` / `BaseTypeMatrixUI` — `set`, `setBatch`, `bind`, `setTierForItems`, `updateChanges`;
- `ElementAdder_Tier.addTier/removeTier`;
- `Conditional` / `EntryBuilder` / `ElementAdder_Stat` — кастомные правила и условия.

Стратегия: использовать эти методы, а не DOM-клики. Если операция не выражается родным методом, инструмент отказывает с `TIERLIST_EDIT_UNSUPPORTED`/`RULE_EDIT_UNSUPPORTED`.

## Подводные камни

1. **Строгость.** Если правило неактивно на текущей строгости, FilterBlade может выбросить change при загрузке saveState. Проверять так:

   ```js
   entry.isActive_ForUser()   // true/false
   entry.getFrozen()          // true/false
   entry.getStrictnessInfo()  // "Disabled starting with Uber Plus Strict"
   entry.getStrictnessTag()   // ["D", 5]
   ```

   Канонический change для активного правила проверен и на `Semi-Strict`, и на `Uber Plus Strict` — он переживает round-trip. Первая неудача в спайке была вызвана лишним malformed `style` change (initial == new), а не строгостью.
2. **Два target.** OAuth popup имеет `filterblade.xyz` в `redirect_uri`; выбирать target по точному origin.
3. **`handleCustomFile` не ждёт загрузку.** Нужно опрашивать `isCurrentlyLoadingSaveState`.
4. **Автосейв.** `changeStorage.getAutoSave()` берёт `localStorage['ChangeSave:0']`; `handleCustomFile` обновляет его. Перед экспериментами лучше сохранять снимок.
5. **Spurious style change.** Если менять entry напрямую и вызывать `notifyAll('SetTextColorStyle')`, можно получить лишний `style` change с `initialValue == newValue`. Канонический путь — `VisualEditor.set_Value`, он даёт только `normal` change.
6. **Confirm при смене темы.** `selectFilter('style', ...)` может вызвать `confirm()` и удалить style-изменения. В MVP не трогаем.
7. **Версии.** `gFilterBlade.aversion`, `metaData.filterVersion`, option file version. При несовпадении self-check должен падать с `FILTERBLADE_API_CHANGED`.

## Стабилизация REA

Сейчас регистрация REA указывает на:

- `C:\Users\usser\AppData\Local\Temp\opencode\node24\node-v24.22.3-win-x64\node.exe`
- `C:\Users\usser\AppData\Local\npm-cache\_npx\af752b90495482d7\node_modules\rea-agents\scripts\rea.mjs`

Временная папка может быть очищена. Варианты:

1. Установить Node 24 LTS в постоянное место (winget/официальный installer) и перезапустить `npx rea-agents@latest setup --client opencode`.
2. Оставить Node 24 в `C:\Users\usser\.local\node24` и обновить регистрацию вручную.
3. Не использовать REA в runtime; держать его как dev-инструмент и чинить при необходимости.

Для проекта REA не нужен в runtime. Он нужен, если FilterBlade обновит внутренности и bridge сломается.

## Полезные команды REA

```powershell
npx rea-agents doctor --client opencode --json
npx rea-agents setup --client opencode --dry-run --json
npx rea-agents setup --client opencode --yes --json
```

MCP-инструменты REA:

- `list_browser_targets`
- `inspect_web_page`
- `analyze_web_bundle`
- `capture_web_screenshot`
- `observe_web_session`

Для пассивного просмотра страницы:

```json
{
  "cdp_endpoint": "http://127.0.0.1:9222",
  "target_id": "<id из list_browser_targets>"
}
```
