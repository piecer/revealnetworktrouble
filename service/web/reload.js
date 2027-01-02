{
  const hint = document.getElementById('console-reload');
  if (hint) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = hint.dataset.label;
    button.addEventListener('click', () => location.reload());
    hint.replaceWith(button);
  }
}
