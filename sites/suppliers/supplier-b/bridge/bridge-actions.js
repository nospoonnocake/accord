import {offerAction} from '../site-actions.js';

export function registerActions(actions) {
  actions.register({...offerAction, availability: 'bridge',
    callerOrigins: ['http://127.0.0.1:8081', 'https://accord-household.pages.dev']});
}
