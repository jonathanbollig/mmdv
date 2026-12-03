// Search bar in place of CodeMirror's default one: the same controls, plus a
// "3 of 12" counter, jump-to-match as you type (like Firefox), and a search
// for "(8)" also finding the equation tagged \tag{8}, whose number is only
// rendered and so isn't in the text as "(8)".
import { runScopeHandlers, EditorView } from '@codemirror/view'
import {
  search, SearchQuery, setSearchQuery, getSearchQuery,
  findNext, findPrevious, selectMatches, replaceNext, replaceAll, closeSearchPanel,
} from '@codemirror/search'

const MAX_COUNT = 1000

// What the user typed (spec) -> the query CodeMirror searches with.
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function effectiveQuery(spec) {
  const m = !spec.regexp && /^\(\s*([^()]+?)\s*\)$/.exec(spec.search)
  if (!m) return new SearchQuery(spec)
  const n = escapeRe(m[1])
  return new SearchQuery({
    ...spec, regexp: true, wholeWord: false,
    search: `\\(\\s*${n}\\s*\\)|\\\\tag\\*?\\{\\s*${n}\\s*\\}`,
    replace: spec.replace.replace(/\$/g, '$$$$'), // literal $ in a regexp replacement
  })
}

const specOf = q => ({
  search: q.search, caseSensitive: q.caseSensitive, regexp: q.regexp,
  wholeWord: q.wholeWord, replace: q.replace,
})

// The spec behind a query CodeMirror set itself. Ctrl+F with a selection takes
// the selected text but keeps the previous flags, which may be those of the
// regexp a "(8)" search was turned into.
function rawSpec(q, prev) {
  if (prev && effectiveQuery(prev).eq(q)) return prev
  if (prev && !prev.regexp && q.regexp) {
    // Ctrl+F while one of its matches (say \tag{8}) is selected: keep "(8)".
    const re = effectiveQuery(prev)
    if (new RegExp(`^(?:${re.search})$`, re.caseSensitive ? '' : 'i').test(q.search)) return prev
    return { ...prev, search: q.search }
  }
  return specOf(q)
}

let lastSpec = null // survives closing and reopening the bar

function elt(tag, attrs, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (typeof v === 'function') el.addEventListener(k, v)
    else if (typeof v === 'boolean') el[k] = v
    else el.setAttribute(k, v)
  }
  el.append(...children)
  return el
}

class SearchPanel {
  constructor(view) {
    this.view = view
    this.query = getSearchQuery(view.state)
    this.spec = lastSpec = rawSpec(this.query, lastSpec)
    this.matches = []

    const commit = () => this.commit(true)
    const field = (name, placeholder, mainField) => elt('input', {
      class: 'cm-textfield', name, placeholder, 'aria-label': placeholder, form: '',
      ...(mainField ? { 'main-field': 'true' } : {}), input: commit,
    })
    const check = name => elt('input', { type: 'checkbox', name, form: '', change: commit })
    const button = (name, label, run) =>
      elt('button', { class: 'cm-button', name, type: 'button', click: () => run(view) }, label)

    this.searchField = field('search', 'Find', true)
    this.replaceField = field('replace', 'Replace')
    this.caseField = check('case')
    this.reField = check('re')
    this.wordField = check('word')
    this.count = elt('span', { class: 'cm-search-count', 'aria-live': 'polite' })
    this.dom = elt('div', { class: 'cm-search', keydown: e => this.keydown(e) },
      this.searchField, this.count,
      button('next', 'next', findNext),
      button('prev', 'previous', findPrevious),
      button('select', 'all', selectMatches),
      elt('label', null, this.caseField, 'match case'),
      elt('label', null, this.reField, 'regexp'),
      elt('label', null, this.wordField, 'by word'),
      ...view.state.readOnly ? [] : [
        elt('br'), this.replaceField,
        button('replace', 'replace', replaceNext),
        button('replaceAll', 'replace all', replaceAll),
      ],
      elt('button', { name: 'close', type: 'button', 'aria-label': 'close', click: () => closeSearchPanel(view) }, '×'),
    )
    this.fill()
    this.findAll()
  }

  get top() { return false }

  mount() {
    this.searchField.select()
    this.syncLater()
  }

  // The bar's fields -> state. jump: select the first match from the cursor on,
  // so the counter reads "1 of n" while typing, as in Firefox.
  commit(jump) {
    const spec = {
      search: this.searchField.value, caseSensitive: this.caseField.checked,
      regexp: this.reField.checked, wholeWord: this.wordField.checked,
      replace: this.replaceField.value,
    }
    this.spec = lastSpec = spec
    const query = effectiveQuery(spec)
    if (query.eq(this.query)) return
    this.query = query
    const tr = { effects: [setSearchQuery.of(query)] }
    const m = jump && query.search && query.valid && this.firstMatch(query)
    if (m) {
      tr.selection = { anchor: m.from, head: m.to }
      tr.effects.push(EditorView.scrollIntoView(m.from, { y: 'center' }))
      tr.userEvent = 'select.search'
    }
    this.view.dispatch(tr)
  }

  firstMatch(query) {
    const { state } = this.view, from = state.selection.main.from
    let r = query.getCursor(state, from).next()
    if (r.done) r = query.getCursor(state, 0, from).next() // wrap around
    return r.done ? null : r.value
  }

  // A query CodeMirror set may need translating ("(8)" -> its regexp); that
  // can't be dispatched from inside an update, so do it right after.
  syncLater() {
    if (!effectiveQuery(this.spec).eq(this.query))
      setTimeout(() => { if (this.dom.isConnected) this.commit(false) })
  }

  fill() {
    this.searchField.value = this.spec.search
    this.replaceField.value = this.spec.replace
    this.caseField.checked = this.spec.caseSensitive
    this.reField.checked = this.spec.regexp
    this.wordField.checked = this.spec.wholeWord
  }

  keydown(e) {
    if (runScopeHandlers(this.view, e, 'search-panel')) e.preventDefault()
    else if (e.key === 'Enter' && e.target === this.searchField) {
      e.preventDefault()
      ;(e.shiftKey ? findPrevious : findNext)(this.view)
    } else if (e.key === 'Enter' && e.target === this.replaceField) {
      e.preventDefault()
      replaceNext(this.view)
    }
  }

  update(update) {
    let queryChanged = false
    for (const tr of update.transactions)
      for (const e of tr.effects)
        if (e.is(setSearchQuery)) {
          queryChanged = true
          if (e.value.eq(this.query)) continue // our own commit
          this.query = e.value
          this.spec = lastSpec = rawSpec(e.value, this.spec)
          this.fill()
          this.syncLater()
        }
    if (queryChanged || update.docChanged) this.findAll()
    else if (update.selectionSet) this.showCount()
  }

  findAll() {
    this.matches = []
    const { state } = this.view, q = this.query
    if (q.search && q.valid) {
      const cur = q.getCursor(state)
      for (let r = cur.next(); !r.done && this.matches.length <= MAX_COUNT; r = cur.next())
        this.matches.push(r.value)
    }
    this.showCount()
  }

  showCount() {
    const n = this.matches.length, total = n > MAX_COUNT ? `${MAX_COUNT}+` : n
    const sel = this.view.state.selection.main
    const i = this.matches.findIndex(m => m.from === sel.from && m.to === sel.to)
    this.count.textContent = !this.query.search ? ''
      : !this.query.valid ? 'invalid'
      : n === 0 ? 'no results'
      : i >= 0 ? `${i + 1} of ${total}`
      : `${total} ${n === 1 ? 'match' : 'matches'}`
    this.count.classList.toggle('cm-search-none', !!this.query.search && n === 0)
  }
}

export const searchBar = search({ createPanel: view => new SearchPanel(view) })
