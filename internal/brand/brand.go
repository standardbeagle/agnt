// Package brand holds the agnt mark for the places the Go code shows it. The
// drawing itself is assets/logo.svg; brand_test.go keeps the copies equal.
package brand

import "encoding/base64"

// FaviconSVG is site/static/img/favicon.svg: the mark on whole pixels at 16 px.
const FaviconSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="none" stroke="#ff5c1a" stroke-width="4" d="M2 12V2h10M20 2h10v10M30 20v10H20M12 30H2V20"/><circle cx="16" cy="16" r="6" fill="#ff5c1a"/></svg>`

// FaviconDataURI needs no request, so a page can show it while its server is
// down. Base64 keeps it free of '%', which fmt templates would read as a verb.
var FaviconDataURI = "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(FaviconSVG))

// FaviconLink is the <link> tag for a page agnt itself serves.
var FaviconLink = `<link rel="icon" type="image/svg+xml" href="` + FaviconDataURI + `">`
