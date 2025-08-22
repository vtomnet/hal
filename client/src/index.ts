import React from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';
import '@vtomnet/vchat-react/dist/vchat-react.css';
import App from './App';

const container = document.getElementById('root')!;
const root = createRoot(container);
root.render(React.createElement(App));
