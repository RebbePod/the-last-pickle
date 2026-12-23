export function setupDeveloperCatalog({ request, applyState, refreshDeveloper, submitWith }) {
  const $ = id => document.getElementById(id);
  const catalog = $('developer-catalog');
  const search = $('barcode-search');
  const status = $('barcode-catalog-status');
  const selectPage = $('barcode-select-page');
  const removeSelected = $('barcode-remove-selected');
  const confirmation = $('barcode-delete');
  const confirmationInput = $('barcode-confirm');
  const selected = new Set();
  let page = 1;
  let pageEntries = [];
  let requestId = 0;
  let searchTimer;
  let removal;

  function updateSelection() {
    const onPage = pageEntries.filter(({ code }) => selected.has(code)).length;
    selectPage.checked = pageEntries.length > 0 && onPage === pageEntries.length;
    selectPage.indeterminate = onPage > 0 && !selectPage.checked;
    selectPage.disabled = pageEntries.length === 0;
    removeSelected.disabled = selected.size === 0;
    removeSelected.textContent = selected.size ? `Delete selected (${selected.size})` : 'Delete selected';
  }

  function confirmRemoval(codes) {
    removal = codes;
    confirmation.hidden = false;
    confirmation.reset();
    $('barcode-delete-message').textContent = codes
      ? `Delete ${codes.length} saved ${codes.length === 1 ? 'barcode' : 'barcodes'}? Shopping items and Walmart matches stay in place.`
      : 'Delete the entire barcode catalog? Shopping items and Walmart matches stay in place.';
    confirmationInput.focus();
  }

  function closeConfirmation() {
    confirmation.hidden = true;
    confirmation.reset();
    removal = undefined;
  }

  function entryRow(entry) {
    const { code, name, brand, walmartItemId } = entry;
    const row = document.createElement('li');
    row.innerHTML = `
      <div class="barcode-entry-heading">
        <input type="checkbox">
        <div><strong></strong><code></code></div>
      </div>
      <details>
        <summary>Edit barcode</summary>
        <form class="barcode-edit">
          <label>Product name<input name="name" maxlength="120"></label>
          <label>Brand<input name="brand" maxlength="60"></label>
          <label>Walmart product link<input name="walmartUrl" type="url" maxlength="1500"></label>
          <div class="developer-toolbar">
            <button class="primary-button" type="submit">Save changes</button>
            <button class="secondary-button" type="button">Delete barcode</button>
          </div>
          <p class="field-hint" role="status"></p>
        </form>
      </details>`;
    row.querySelector('strong').textContent = [name || 'Unnamed product', brand].filter(Boolean).join(' · ');
    row.querySelector('code').textContent = code;
    const box = row.querySelector('input');
    box.setAttribute('aria-label', `Select barcode ${code}`);
    box.checked = selected.has(code);
    box.addEventListener('change', () => {
      if (box.checked) selected.add(code);
      else selected.delete(code);
      updateSelection();
    });
    const form = row.querySelector('form');
    form.elements.name.value = name;
    form.elements.brand.value = brand;
    form.elements.walmartUrl.value = walmartItemId ? `https://www.walmart.com/ip/${walmartItemId}` : '';
    form.querySelector('button[type="button"]').addEventListener('click', () => confirmRemoval([code]));
    form.addEventListener('submit', event => {
      event.preventDefault();
      void submitWith(form.querySelector('button[type="submit"]'), async () => {
        try {
          const body = Object.fromEntries(new FormData(form));
          const { state } = await request(`/api/developer/barcodes/${code}`, { method: 'PUT', body });
          applyState(state);
          await refreshDeveloper();
          status.textContent = `Saved barcode ${code}.`;
        } catch (error) {
          form.querySelector('[role="status"]').textContent = error.message;
        }
      });
    });
    return row;
  }

  async function load() {
    if (!catalog.open) return;
    const id = ++requestId;
    status.textContent = 'Loading…';
    try {
      const query = new URLSearchParams({ q: search.value, page });
      const data = await request(`/api/developer/barcodes?${query}`);
      if (id !== requestId) return;
      page = data.page;
      pageEntries = data.entries;
      $('barcode-catalog-list').replaceChildren(...pageEntries.map(entryRow));
      $('barcode-page-status').textContent = `Page ${page} of ${data.pages}`;
      $('barcode-page-prev').disabled = page <= 1;
      $('barcode-page-next').disabled = page >= data.pages;
      status.textContent = `${data.total} ${data.total === 1 ? 'barcode' : 'barcodes'} found`;
      updateSelection();
    } catch (error) {
      if (id === requestId) status.textContent = error.message;
    }
  }

  catalog.addEventListener('toggle', () => { if (catalog.open) void load(); });
  search.addEventListener('input', () => {
    page = 1;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(load, 150);
  });
  for (const [id, offset] of [['barcode-page-prev', -1], ['barcode-page-next', 1]]) {
    $(id).addEventListener('click', () => { page += offset; void load(); });
  }
  selectPage.addEventListener('change', () => {
    const boxes = $('barcode-catalog-list').querySelectorAll('input[type="checkbox"]');
    for (const [index, { code }] of pageEntries.entries()) {
      boxes[index].checked = selectPage.checked;
      if (selectPage.checked) selected.add(code);
      else selected.delete(code);
    }
    updateSelection();
  });
  removeSelected.addEventListener('click', () => confirmRemoval([...selected]));
  $('barcode-remove-all').addEventListener('click', () => confirmRemoval(null));
  $('barcode-delete-cancel').addEventListener('click', closeConfirmation);
  confirmation.addEventListener('submit', event => {
    event.preventDefault();
    const codes = removal;
    void submitWith(confirmation.querySelector('button[type="submit"]'), async () => {
      try {
        const value = confirmationInput.value;
        const data = codes
          ? await request('/api/developer/barcodes', { method: 'DELETE', body: { codes, confirmation: value } })
          : await request('/api/developer/clear', { method: 'POST', body: { target: 'barcodes', confirmation: value } });
        if (codes) for (const code of codes) selected.delete(code);
        else selected.clear();
        applyState(data.state);
        closeConfirmation();
        await refreshDeveloper();
        const unit = data.removed === 1 ? 'barcode' : 'barcodes';
        status.textContent = codes ? `Deleted ${data.removed} saved ${unit}.` : 'Barcode catalog cleared.';
      } catch (error) {
        status.textContent = error.message;
      }
    });
  });

  return {
    load,
    reset() {
      ++requestId;
      clearTimeout(searchTimer);
      catalog.open = false;
      closeConfirmation();
      selected.clear();
      pageEntries = [];
      page = 1;
      search.value = '';
      $('barcode-catalog-list').replaceChildren();
      updateSelection();
    },
  };
}
