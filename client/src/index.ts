import React from 'react';
import { createRoot } from 'react-dom/client';
import '@vtlib/ui-react/styles.css';
import './app.css';
import App from './App';

const container = document.getElementById('root')!;
const root = createRoot(container);
root.render(React.createElement(App));
