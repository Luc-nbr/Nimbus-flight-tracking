// Generates reference SimConnect packets with node-simconnect, for the Rust client tests.
const sc = require(process.argv[2]);
const conn = new sc.SimConnectConnection('Nimbus Tracker', sc.Protocol.KittyHawk);
const out = [];
conn._clientSocket.write = (buf) => out.push(Buffer.from(buf).toString('hex'));
conn._open();
clearTimeout(conn._openTimeout);
conn.addToDataDefinition(0, 'PLANE LATITUDE', 'degrees', sc.SimConnectDataType.FLOAT64);
conn.addToDataDefinition(1, 'TITLE', null, sc.SimConnectDataType.STRING256);
conn.requestDataOnSimObject(0, 0, sc.SimConnectConstants.OBJECT_ID_USER, sc.SimConnectPeriod.SIM_FRAME, 0, 0, 3, 0);
conn.requestDataOnSimObject(2, 2, sc.SimConnectConstants.OBJECT_ID_USER, sc.SimConnectPeriod.VISUAL_FRAME, sc.DataRequestFlag.DATA_REQUEST_FLAG_CHANGED, 0, 0, 0);
conn.subscribeToSystemEvent(0, 'Pause');
conn.requestDataOnSimObjectType(3, 3, 100000, sc.SimObjectType.AIRCRAFT);
console.log(JSON.stringify({ open: out[0], add_latitude: out[1], add_title: out[2], request_main: out[3], request_touchdown: out[4], subscribe_pause: out[5], request_traffic: out[6] }, null, 1));
