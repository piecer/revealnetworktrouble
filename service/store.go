package main

import (
	"bytes"
	"crypto/rand"
	"crypto/subtle"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
	"golang.org/x/crypto/argon2"
)

const (
	schema     = "accounts-v1-argon2id-64m-3-4"
	maxUsers   = 256
	auditLimit = 10000
)

var (
	usersKey  = []byte("accounts")
	auditKey  = []byte("events")
	validName = regexp.MustCompile(`^[a-z][a-z0-9_.-]{2,31}$`)
	errStore  = errors.New("account store unavailable or invalid")
)

type profile struct {
	Name       string `json:"name"`
	Role       string `json:"role"`
	Active     bool   `json:"active"`
	MustChange bool   `json:"mustChange"`
	Version    int64  `json:"version"`
}
type account struct {
	profile
	Salt []byte
	Hash []byte
}

func validRole(role string) bool { return role == "admin" || role == "operator" || role == "viewer" }
func validPassword(p string) bool {
	return utf8.ValidString(p) && len(p) <= 256 && utf8.RuneCountInString(p) >= 15 && strings.TrimSpace(p) != ""
}
func hash(p string, salt []byte) []byte { return argon2.IDKey([]byte(p), salt, 3, 64*1024, 4, 32) }
func (u *account) setPassword(p string) {
	u.Salt = make([]byte, 16)
	rand.Read(u.Salt)
	u.Hash = hash(p, u.Salt)
}
func (u account) matches(p string) bool {
	return subtle.ConstantTimeCompare(hash(p, u.Salt), u.Hash) == 1
}

type event struct {
	At      time.Time `json:"at"`
	ID      string    `json:"id"`
	Actor   string    `json:"actor"`
	Role    string    `json:"role"`
	Action  string    `json:"action"`
	Account string    `json:"account,omitempty"`
	Status  int       `json:"status"`
}

func (e event) append(tx *bolt.Tx) error {
	b := tx.Bucket(auditKey)
	if b == nil {
		return errStore
	}
	seq, err := b.NextSequence()
	if err != nil {
		return err
	}
	data, err := json.Marshal(e)
	if err != nil {
		return err
	}
	if err = b.Put(binary.BigEndian.AppendUint64(nil, seq), data); err != nil {
		return err
	}
	if seq > auditLimit {
		return b.Delete(binary.BigEndian.AppendUint64(nil, seq-auditLimit))
	}
	return nil
}
func putAccount(tx *bolt.Tx, u account) error {
	data, err := json.Marshal(u)
	if err != nil {
		return err
	}
	b := tx.Bucket(usersKey)
	if b == nil {
		return errStore
	}
	return b.Put([]byte(u.Name), data)
}
func private(path string, dir bool) bool {
	st, err := os.Lstat(path)
	return err == nil && privateInfo(st, dir)
}

func privateInfo(st os.FileInfo, dir bool) bool {
	raw, ok := st.Sys().(*syscall.Stat_t)
	if !ok || raw.Uid != uint32(os.Geteuid()) {
		return false
	}
	if dir {
		return st.IsDir() && st.Mode().Perm() == 0700
	}
	return st.Mode().IsRegular() && st.Mode().Perm() == 0600 && raw.Nlink == 1 && st.Size() > 0
}
func database(dir string, create bool) (*bolt.DB, error) {
	if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir || !private(dir, true) {
		return nil, errors.New("use an absolute, private 0700 directory")
	}
	path := filepath.Join(dir, "accounts.db")
	if !create && !private(path, false) {
		return nil, errStore
	}
	// Never create missing authority on serve, and never take over an existing file on init.
	opt := &bolt.Options{Timeout: time.Second, OpenFile: func(name string, flags int, mode os.FileMode) (*os.File, error) {
		flags |= syscall.O_NOFOLLOW
		if create {
			flags |= os.O_CREATE | os.O_EXCL
		} else {
			flags &^= os.O_CREATE
		}
		return os.OpenFile(name, flags, 0600)
	}}
	db, err := bolt.Open(path, 0600, opt)
	if err != nil {
		return nil, errStore
	}
	return db, nil
}
func initialize(dir, name, password string) error {
	if !validName.MatchString(name) || !validPassword(password) {
		return errors.New("use a lowercase login (3–32) and a passphrase (15+ characters, at most 256 bytes)")
	}
	db, err := database(dir, true)
	if err != nil {
		return err
	}
	defer db.Close()
	u := account{profile: profile{Name: name, Role: "admin", Version: 1, Active: true}}
	u.setPassword(password)
	return db.Update(func(tx *bolt.Tx) error {
		for _, key := range [][]byte{usersKey, auditKey, []byte(schema)} {
			if _, err := tx.CreateBucket(key); err != nil {
				return err
			}
		}
		if err := putAccount(tx, u); err != nil {
			return err
		}
		return (event{At: time.Now().UTC(), ID: rand.Text(), Actor: name, Role: "admin", Action: "init", Status: 200}).append(tx)
	})
}
func load(db *bolt.DB) (map[string]account, error) {
	users := make(map[string]account)
	admin := false
	err := db.View(func(tx *bolt.Tx) error {
		if tx.Bucket([]byte(schema)) == nil || tx.Bucket(usersKey) == nil || tx.Bucket(auditKey) == nil {
			return errStore
		}
		return tx.Bucket(usersKey).ForEach(func(k, v []byte) error {
			var u account
			if len(users) >= maxUsers || len(v) > 2048 || json.Unmarshal(v, &u) != nil || string(k) != u.Name || !validName.Match(k) || !validRole(u.Role) || u.Version < 1 || len(u.Salt) != 16 || len(u.Hash) != 32 {
				return errStore
			}
			// Schema v1 is written exclusively by putAccount. Reject omitted flags,
			// duplicate fields and incompatible encodings instead of assuming defaults.
			canonical, err := json.Marshal(u)
			if err != nil || !bytes.Equal(v, canonical) {
				return errStore
			}
			users[u.Name] = u
			admin = admin || (u.Role == "admin" && u.Active && !u.MustChange)
			return nil
		})
	})
	if err != nil || !admin {
		return nil, fmt.Errorf("%w: check schema and active administrator", errStore)
	}
	return users, nil
}
