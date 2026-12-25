export function saveLocal(name: string, data: unknown) {
  const csv = typeof data === 'string';
  const blob = data instanceof Blob ? data : new Blob([csv ? data : JSON.stringify(data, null, 2)], {
    type: csv ? 'text/csv;charset=utf-8' : 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function inlineWorker(id: string) {
  const element = document.getElementById(id);
  if (!element?.textContent) throw Error('Le moteur de lecture manque dans cette copie.');
  const url = URL.createObjectURL(new Blob([element.textContent], { type: 'text/javascript' }));
  try {
    return new Worker(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}
