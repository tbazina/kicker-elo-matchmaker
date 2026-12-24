import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import App from './App';
import './index.css';

function setEnglishValidationMessage(event: Event) {
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
  const { validity } = field;
  field.setCustomValidity(
    validity.valueMissing ? 'Complete this field.'
      : validity.rangeUnderflow || validity.rangeOverflow ? 'Enter a value within the allowed range.'
        : validity.stepMismatch ? 'Enter a whole number.'
          : 'Check the value in this field.',
  );
}

document.addEventListener('invalid', setEnglishValidationMessage, true);
document.addEventListener('input', (event) => {
  const field = event.target;
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    field.setCustomValidity('');
  }
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false } },
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
