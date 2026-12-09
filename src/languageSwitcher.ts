/*
 * The language picker, shared by the popup's Options tab and the Firefox
 * options page so the two cannot drift. The first option follows the browser
 * and clears the saved choice; the rest name each language in itself.
 */
import { t, getStoredLocale, setLocale, isLocale, onLocaleChange, LOCALES, LOCALE_NAMES } from './i18n'

async function fill (select: HTMLSelectElement): Promise<void> {
  const stored = await getStoredLocale()
  const auto = document.createElement('option')
  auto.value = ''
  auto.textContent = t('options.language.auto')
  const options = [auto]
  for (const l of LOCALES) {
    const o = document.createElement('option')
    o.value = l
    o.lang = l
    o.textContent = LOCALE_NAMES[l]
    options.push(o)
  }
  select.replaceChildren(...options)
  select.value = stored ?? ''
}

/** Wire the picker with the given id. Safe to call when the page has none. */
export function wireLanguageSwitcher (id = 'languageSwitcher'): void {
  const select = document.getElementById(id) as HTMLSelectElement | null
  if (select == null) return
  void fill(select)
  select.addEventListener('change', () => {
    const v = select.value
    void setLocale(isLocale(v) ? v : null)
  })
  // Another surface may change the language; the "follow the browser" label and the selection follow it.
  onLocaleChange(() => { void fill(select) })
}
