import { render } from 'preact';
import '../../dashboard.css';
import { Home } from './home';

const root = document.getElementById('app');
if (!root) throw new Error('Missing app root');
render(<Home />, root);
