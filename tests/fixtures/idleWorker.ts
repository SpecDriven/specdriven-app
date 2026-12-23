// A hosted worker that does nothing but stay up
// (tests/gatewayTokenSocket.test.ts). It is a file of the checkout because a
// worker's uid must be able to read the folder its entry is in: started from
// a folder it cannot list, bun exits at once, and the spawner then ends
// everything else running as that uid.

setInterval(() => {}, 1000);
