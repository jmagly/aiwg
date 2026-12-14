// Capture loop argv without invoking any provider or model.
console.log(JSON.stringify({ type: 'permission-fixture', argv: process.argv.slice(2) }));
