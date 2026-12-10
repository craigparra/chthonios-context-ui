import { Context, Singleton } from '@alt-javascript/cdi';
import { Auth, Client } from '../service/Client.js';
import { Reader } from '../service/Reader.js';

export default new Context([new Singleton(Auth), new Singleton(Client), new Singleton(Reader)]);
