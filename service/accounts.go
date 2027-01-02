package main

import (
	"encoding/json"
	bolt "go.etcd.io/bbolt"
	"net/http"
	"sort"
	"strings"
)

func (s *service) accountRoute(r *http.Request, x *session, body []byte, e event) reply {
	path := r.Method + " " + r.URL.Path
	e.Action = strings.TrimPrefix(r.URL.Path, "/auth/")
	if path == "POST /auth/password" {
		var in struct {
			Current  string `json:"current"`
			Password string `json:"password"`
		}
		if !strict(body, &in) || !validPassword(in.Password) || in.Current == in.Password {
			return fail(400)
		}
		if !s.attempts.allow("change:"+x.Name, 5, s.now()) {
			return s.reject(e, 429)
		}
		u := s.users[x.Name]
		ok := false
		if !s.passwordWork(func() {
			ok = u.matches(in.Current)
			if ok {
				u.setPassword(in.Password)
			}
		}) {
			return s.reject(e, 429)
		}
		if x != s.current(r) {
			return fail(401)
		}
		if !ok {
			return s.reject(e, 403)
		}
		u.MustChange = false
		return s.save(u, e)
	}
	if s.users[x.Name].MustChange {
		e.Action = "restricted"
		return s.reject(e, 403)
	}
	switch path {
	case "GET /auth/sessions":
		x.Last = s.now()
		rows := []session{}
		for _, v := range s.sessions {
			if v.Name == x.Name && !v.expired(x.Last) {
				rows = append(rows, *v)
			}
		}
		sort.Slice(rows, func(i, j int) bool { return rows[i].Created.After(rows[j].Created) })
		return success(rows)
	case "POST /auth/revoke":
		var in struct {
			ID string `json:"id"`
		}
		if !strict(body, &in) || in.ID == "" || x.ID == in.ID {
			return fail(400)
		}
		for _, v := range s.sessions {
			if v.Name == x.Name && v.ID == in.ID {
				if s.record(e, 200) != nil {
					return fail(503)
				}
				s.revoke(x.Name, in.ID)
				return success(struct{}{})
			}
		}
		return fail(404)
	case "GET /auth/users", "GET /auth/audit", "POST /auth/create", "POST /auth/update", "POST /auth/reset", "POST /auth/revoke-all":
		if e.Role != "admin" {
			return s.reject(e, 403)
		}
	default:
		return fail(404)
	}
	x.Last = s.now()
	switch path {
	case "GET /auth/users":
		rows := make([]profile, 0, len(s.users))
		for _, u := range s.users {
			rows = append(rows, u.profile)
		}
		sort.Slice(rows, func(i, j int) bool { return rows[i].Name < rows[j].Name })
		return success(rows)
	case "GET /auth/audit":
		rows := []event{}
		err := s.db.View(func(tx *bolt.Tx) error {
			b := tx.Bucket(auditKey)
			if b == nil {
				return errStore
			}
			c := b.Cursor()
			for k, v := c.Last(); k != nil && len(rows) < 100; k, v = c.Prev() {
				var row event
				if json.Unmarshal(v, &row) != nil {
					return errStore
				}
				rows = append(rows, row)
			}
			return nil
		})
		if err != nil {
			return fail(503)
		}
		return success(rows)
	case "POST /auth/create":
		var in struct {
			Name     string `json:"name"`
			Role     string `json:"role"`
			Password string `json:"password"`
		}
		if !strict(body, &in) || !validName.MatchString(in.Name) || !validRole(in.Role) || !validPassword(in.Password) {
			return fail(400)
		}
		if _, ok := s.users[in.Name]; ok || len(s.users) >= maxUsers {
			return fail(409)
		}
		u := account{profile: profile{Name: in.Name, Role: in.Role, Active: true, MustChange: true}}
		if !s.passwordWork(func() { u.setPassword(in.Password) }) {
			return s.reject(e, 429)
		}
		if x != s.current(r) {
			return fail(401)
		}
		return s.save(u, e)
	}
	var in struct {
		Name     string  `json:"name"`
		Version  int64   `json:"version"`
		Role     *string `json:"role"`
		Active   *bool   `json:"active"`
		Password *string `json:"password"`
	}
	if !strict(body, &in) || in.Version < 1 || !validName.MatchString(in.Name) {
		return fail(400)
	}
	u, ok := s.users[in.Name]
	if !ok || u.Version != in.Version {
		return fail(409)
	}
	switch path {
	case "POST /auth/update":
		if in.Active == nil || in.Role == nil || !validRole(*in.Role) || in.Password != nil {
			return fail(400)
		}
		if u.Active == *in.Active && u.Role == *in.Role {
			return success(u.profile)
		}
		u.Active = *in.Active
		u.Role = *in.Role
	case "POST /auth/reset":
		if in.Role != nil || in.Active != nil || in.Password == nil || !validPassword(*in.Password) {
			return fail(400)
		}
		if !s.passwordWork(func() { u.setPassword(*in.Password) }) {
			return s.reject(e, 429)
		}
		if x != s.current(r) {
			return fail(401)
		}
		u.MustChange = true
	case "POST /auth/revoke-all":
		if in.Role != nil || in.Active != nil || in.Password != nil {
			return fail(400)
		}
	}
	return s.save(u, e)
}

// Recheck the revision after any unlocked password work. Even a revoke-all
// increments the version so a pending login cannot restore revoked authority.
func (s *service) save(u account, e event) reply {
	if s.users[u.Name].Version != u.Version || (u.Version == 0 && len(s.users) >= maxUsers) {
		return fail(409)
	}
	ready := u.Role == "admin" && u.Active && !u.MustChange
	for name, other := range s.users {
		if name != u.Name && other.Role == "admin" && other.Active && !other.MustChange {
			ready = true
			break
		}
	}
	if !ready {
		return fail(409)
	}
	u.Version++
	e.At = s.now().UTC()
	e.Account = u.Name
	e.Status = 200
	if err := s.db.Update(func(tx *bolt.Tx) error {
		if err := putAccount(tx, u); err != nil {
			return err
		}
		return e.append(tx)
	}); err != nil {
		return fail(503)
	}
	s.users[u.Name] = u
	s.revoke(u.Name, "")
	res := success(u.profile)
	if u.Name == e.Actor {
		res.cookie = cookie("")
	}
	return res
}
