module github.com/network-troubleshooting-company/checknetwork/service

go 1.27.5

require (
	github.com/network-troubleshooting-company/checknetwork v0.0.0
	go.etcd.io/bbolt v1.5.1
	golang.org/x/crypto v0.62.0
	golang.org/x/net v0.65.0
	golang.org/x/term v0.49.0
)

require golang.org/x/sys v0.51.0 // indirect

replace github.com/network-troubleshooting-company/checknetwork => ..
