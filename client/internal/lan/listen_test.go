package lan

import "net"

func listenOn(addr string) (net.Listener, error) { return net.Listen("tcp", addr) }
