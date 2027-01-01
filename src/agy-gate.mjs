// Run by agy before every tool call. The answer is always no, whatever was asked, so it is given before the question is even read.
process.stdout.write(JSON.stringify({ decision: 'deny', reason: 'Tools are disabled in Slab Check.' }));
process.stdin.on('error', () => {}).resume(); // read to the end, so that agy never writes into a closed pipe
