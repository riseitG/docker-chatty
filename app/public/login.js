const form = document.querySelector('#login-form');
const error = document.querySelector('#login-error');
const submit = form.querySelector('button');

form.onsubmit = async (event) => {
  event.preventDefault();
  const { username, password, remember } = form.elements;
  submit.disabled = true;
  error.hidden = true;
  let message = 'The server cannot be reached.';
  try {
    const res = await fetch('api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username.value, password: password.value, remember: remember.checked }),
    });
    if (res.ok) {
      location.replace('./');
      return;
    }
    message = (await res.json()).error ?? message;
  } catch { /* keeps the message */ }
  submit.disabled = false;
  error.textContent = message;
  error.hidden = false;
  password.value = '';
  password.focus();
};
