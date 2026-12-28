// How the storage bot handles Drop-Off chests (Food & Settings page, settings key storage_click_mode).
//   classic (default since 1.12.0, the owner's A/B test): the pre-1.8.1 behaviour. It takes
//            dump stacks with left-click pickups, stops collecting as soon as it has no free
//            slot, makes at most 4 trips per dump, and sends clicks exactly as Mineflayer
//            builds them (none of the 1.9.3-1.11.2 click changes).
//   modern:  1.8.1-1.11.2. It fills the inventory or empties the dump (up to 50 trips) and
//            uses shift-click pickups, cursor tracking and put-away, packet fixes and
//            phantom-cursor handling.
// Every click is verified with the server in both modes.
const MODES=['classic','modern'];
let current=null;
function load(){try{const v=require('../host/database').prepare("SELECT value FROM settings WHERE key='storage_click_mode'").get()?.value;return MODES.includes(v)?v:'classic';}catch{return 'classic';}}
function mode(){return current||(current=load());}
function classic(){return mode()==='classic';}
function setMode(m){if(!MODES.includes(m))throw Error('Mode must be classic or modern');require('../host/database').prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('storage_click_mode',?)").run(m);current=m;return m;}
function useMode(m){current=m||null;}   // tests
module.exports={MODES,mode,classic,setMode,useMode};
