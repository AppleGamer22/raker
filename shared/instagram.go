package shared

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type InstagramUserID struct {
	Data struct {
		User struct {
			ID string `json:"id"`
		} `json:"user"`
	} `json:"data"`
}

type InstagramPostIncognito struct {
	Data struct {
		ShortcodeMedia struct {
			EdgeSidecarChildren struct {
				Edges []struct {
					Node struct {
						DisplayURL string `json:"display_url"`
						VideoURL   string `json:"video_url"`
					} `json:"node"`
				} `json:"edges"`
			} `json:"edge_sidecar_to_children"`
			Owner struct {
				Username string `json:"username"`
			} `json:"owner"`
			DisplayURL string `json:"display_url"`
			VideoURL   string `json:"video_url"`
		} `json:"xdt_shortcode_media"`
	} `json:"data"`
}

type InstagramItem struct {
	CarouselMedia []struct {
		ImageVersions2 struct {
			Candidates []struct {
				URL string `json:"url"`
			} `json:"candidates"`
		} `json:"image_versions2"`
		VideoVersions []struct {
			URL string `json:"url"`
		} `json:"video_versions"`
	} `json:"carousel_media"`
	ImageVersions2 struct {
		Candidates []struct {
			URL string `json:"url"`
		} `json:"candidates"`
	} `json:"image_versions2"`
	VideoVersions []struct {
		URL string `json:"url"`
	} `json:"video_versions"`
	User struct {
		Username string `json:"username"`
	} `json:"user"`
	Code      string `json:"code"`
	MediaType int    `json:"media_type"`
}

func (item *InstagramItem) URLs() []string {
	output := make([]string, 0, len(item.CarouselMedia)+1)
	if len(item.CarouselMedia) > 0 {
		for _, media := range item.CarouselMedia {
			if len(media.VideoVersions) > 0 {
				output = append(output, media.VideoVersions[0].URL)
			}
			if len(media.ImageVersions2.Candidates) > 0 {
				output = append(output, media.ImageVersions2.Candidates[0].URL)
			}
		}
	} else {
		if len(item.VideoVersions) > 0 {
			output = append(output, item.VideoVersions[0].URL)
		}
		if len(item.ImageVersions2.Candidates) > 0 {
			output = append(output, item.ImageVersions2.Candidates[0].URL)
		}
	}
	return output
}

func (post *InstagramPostIncognito) URLs() []string {
	output := make([]string, 0, len(post.Data.ShortcodeMedia.EdgeSidecarChildren.Edges)+1)
	if len(post.Data.ShortcodeMedia.EdgeSidecarChildren.Edges) > 0 {
		for _, media := range post.Data.ShortcodeMedia.EdgeSidecarChildren.Edges {
			if media.Node.VideoURL != "" {
				output = append(output, media.Node.VideoURL)
			}
			if media.Node.DisplayURL != "" {
				output = append(output, media.Node.DisplayURL)
			}
		}
	} else {
		if post.Data.ShortcodeMedia.VideoURL != "" {
			output = append(output, post.Data.ShortcodeMedia.VideoURL)
		}
		if post.Data.ShortcodeMedia.DisplayURL != "" {
			output = append(output, post.Data.ShortcodeMedia.DisplayURL)
		}
	}
	return output
}

type InstagramPost struct {
	// ProfileGridItems []struct {} `json:"profile_grid_items"`
	Items [1]InstagramItem `json:"items"`
}

type InstagramReels struct {
	ReelsMedia [1]struct {
		User struct {
			Username string `json:"username"`
		} `json:"user"`
		Items []InstagramItem `json:"items"`
	} `json:"reels_media"`
}

type Instagram struct {
	// fbsrCookie    http.Cookie
	sessionCookie http.Cookie
	userCookie    http.Cookie
}

var (
	// instagramRegExpMediaID              = regexp.MustCompile(`media_id\":\"([0-9]+)`)
	instagramRegExpDATR                 = regexp.MustCompile(`_js_datr\":{\"value":\"([0-9a-zA-Z-]+)`)
	instagramRegExpLSD                  = regexp.MustCompile(`lsd\":\"([0-9a-zA-Z-]+)`)
	instagramRegExpScriptWithDocumentID = regexp.MustCompile(`<link rel=\"preload\" href=\"(.*?)\" as=\"script\" crossorigin=\"anonymous\" nonce=".*?" />`)
	instagramRegExpDocumentID           = regexp.MustCompile(`__d\(\"PolarisPostActionLoadPostQueryQuery_instagramRelayOperation\",\[\],\(function\(a,b,c,d,e,f\){e\.exports=\"([0-9]+)\"}\),null\);`)
	instagramRegExpPostJSON             = regexp.MustCompile(`<script type="application/json"\s*nonce="\S*"\s*data-content-len="\d*"\s*data-sjs>.*"data":{"xdt_api__v1__media__shortcode__web_info":(.*)},"(?:extensions|errors)":.*</script>`)
	instagramIncognitoRegExpPostJSON    = regexp.MustCompile(`<script type="application/json"\s*nonce="\S*"\s*data-content-len="\d*"\s*data-sjs>.*"if_not_gated_logged_out":(.*),"gating_ruling":null,.*</script>`)
)

const scriptWithDocumentMatch = 1

func NewInstagram(sessionID, userID string) Instagram {
	return Instagram{
		// fbsrCookie: http.Cookie{
		// 	Name:     "fbsr_124024574287414",
		// 	Value:    fbsr,
		// 	Domain:   ".instagram.com",
		// 	Path:     "/",
		// 	SameSite: http.SameSiteNoneMode,
		// },
		sessionCookie: http.Cookie{
			Name:     "sessionid",
			Value:    sessionID,
			Domain:   ".instagram.com",
			Path:     "/",
			HttpOnly: true,
			Secure:   true,
		},
		userCookie: http.Cookie{
			Name:   "ds_user_id",
			Value:  userID,
			Domain: ".instagram.com",
			Path:   "/",
			Secure: true,
		},
	}
}

func (instagram *Instagram) Post(post string, incognito bool) ([]string, string, error) {
	htmlURL := fmt.Sprintf("https://www.instagram.com/p/%s", post)
	htmlRequest, err := http.NewRequest(http.MethodGet, htmlURL, nil)
	if err != nil {
		return []string{}, "", err
	}

	// htmlRequest.AddCookie(&instagram.fbsrCookie)
	if !incognito {
		htmlRequest.AddCookie(&instagram.sessionCookie)
		htmlRequest.AddCookie(&instagram.userCookie)
	}

	htmlRequest.Header.Add("referer", "https://www.instagram.com/")
	htmlRequest.Header.Add("Connection", "keep-alive")

	client := NewClient([]string{})

	htmlResponse, err := client.Do(htmlRequest)
	if err != nil {
		return []string{}, "", err
	}
	defer htmlResponse.Body.Close()

	htmlBody, err := io.ReadAll(htmlResponse.Body)
	if err != nil {
		return []string{}, "", err
	}

	jsonMatch := (func() []string {
		if incognito {
			return instagramIncognitoRegExpPostJSON.FindStringSubmatch(string(htmlBody))
		}
		return instagramRegExpPostJSON.FindStringSubmatch(string(htmlBody))
	})()
	if len(jsonMatch) != 2 {
		// filename := fmt.Sprintf("instagram_%s.html", time.Now().Format("20060102_150405"))
		// if err := os.WriteFile(filename, htmlBody, 0644); err != nil {
		// 	fmt.Println("failed to save html body:", err)
		// } else {
		// 	fmt.Println("saved html body to", filename)
		// }
		return []string{}, "", errors.New("could not find JSON ID")
	}

	var instagramPost InstagramPost
	if incognito {
		var instagramItem InstagramItem
		if err := json.Unmarshal([]byte(jsonMatch[1]), &instagramItem); err != nil {
			return []string{}, "", err
		}
		instagramPost.Items = [1]InstagramItem{instagramItem}
	} else {
		if err := json.Unmarshal([]byte(jsonMatch[1]), &instagramPost); err != nil {
			return []string{}, "", err
		}
	}

	media := instagramPost.Items[0]
	username := media.User.Username
	URLs := media.URLs()

	return URLs, username, nil
}

func extractDocumentIDFromScripts(client *http.Client, jsURLs [][]string) (string, error) {
	for _, match := range jsURLs {
		jsURL := match[1]
		if jsURL == "" {
			continue
		}
		jsRequest, err := http.NewRequest(http.MethodGet, jsURL, nil)
		if err != nil {
			continue
		}
		jsRequest.Header.Add("Referer", "https://www.instagram.com/")

		jsResponse, err := client.Do(jsRequest)
		if err != nil {
			continue
		}
		defer jsResponse.Body.Close()

		jsBody, err := io.ReadAll(jsResponse.Body)
		if err != nil {
			continue
		}
		documentIDs := instagramRegExpDocumentID.FindStringSubmatch(string(jsBody))
		if documentIDs == nil || documentIDs[1] == "" {
			continue
		}
		return documentIDs[1], nil
	}
	return "", errors.New("could not find document ID")

}

func InstagramIncognito(post string) ([]string, string, []*http.Cookie, error) {
	htmlURL := fmt.Sprintf("https://www.instagram.com/p/%s", post)
	htmlRequest, err := http.NewRequest(http.MethodGet, htmlURL, nil)
	if err != nil {
		return []string{}, "", []*http.Cookie{}, err
	}

	htmlRequest.Header.Add("x-ig-app-id", "936619743392459")
	htmlRequest.Header.Add("Referer", "https://www.instagram.com/")

	client := NewClient([]string{})

	htmlResponse, err := client.Do(htmlRequest)
	if err != nil {
		return []string{}, "", []*http.Cookie{}, err
	}
	defer htmlResponse.Body.Close()

	htmlBody, err := io.ReadAll(htmlResponse.Body)
	if err != nil {
		return []string{}, "", []*http.Cookie{}, err
	}

	datrMatches := instagramRegExpDATR.FindStringSubmatch(string(htmlBody))
	if len(datrMatches) == 0 || datrMatches[1] == "" {
		return []string{}, "", []*http.Cookie{}, errors.New("could not find datr value")
	}

	lsdMatches := instagramRegExpLSD.FindStringSubmatch(string(htmlBody))
	if len(datrMatches) == 0 || datrMatches[1] == "" {
		return []string{}, "", []*http.Cookie{}, errors.New("could not find lsd value")
	}

	jsURLs := instagramRegExpScriptWithDocumentID.FindAllStringSubmatch(string(htmlBody), 4)
	documentID, err := extractDocumentIDFromScripts(client, jsURLs)
	if err != nil {
		return []string{}, "", []*http.Cookie{}, err
	}

	form := url.Values{
		"lsd":       {lsdMatches[1]},
		"doc_id":    {documentID},
		"variables": {fmt.Sprintf(`{"shortcode":"%s","fetch_comment_count":40,"fetch_related_profile_media_count":3,"parent_comment_count":24,"child_comment_count":3,"fetch_like_count":10,"fetch_tagged_user_count":null,"fetch_preview_comment_count":2,"has_threaded_comments":true,"hoisted_comment_id":null,"hoisted_reply_id":null}`, post)},
	}

	jsonRequest, err := http.NewRequest(http.MethodPost, "https://www.instagram.com/graphql/query", strings.NewReader(form.Encode()))
	if err != nil {
		return []string{}, "", []*http.Cookie{}, err
	}
	jsonRequest.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	jsonRequest.Header.Add("sec-fetch-site", "same-origin")
	jsonRequest.Header.Add("x-ig-app-id", "936619743392459")
	jsonRequest.Header.Add("x-asbd-id", "129477")
	jsonRequest.Header.Add("x-fb-friendly-name", "PolarisPostActionLoadPostQueryQuery")
	jsonRequest.Header.Add("referer", htmlURL)

	jsonRequest.AddCookie(&http.Cookie{
		Domain:   ".instagram.com",
		Name:     "datr",
		Value:    datrMatches[1],
		Path:     "/",
		Expires:  time.Now().AddDate(2, 0, 0),
		Secure:   true,
		HttpOnly: true,
	})
	for _, cookie := range htmlResponse.Cookies() {
		jsonRequest.AddCookie(cookie)
	}

	jsonResponse, err := client.Do(jsonRequest)
	if err != nil {
		return []string{}, "", []*http.Cookie{}, err
	}
	defer jsonResponse.Body.Close()

	// body, _ := io.ReadAll(jsonResponse.Body)
	// fmt.Println(string(body))

	var instagramPost InstagramPostIncognito
	if err := json.NewDecoder(jsonResponse.Body).Decode(&instagramPost); err != nil {
		return []string{}, "", []*http.Cookie{}, err
	}

	username := instagramPost.Data.ShortcodeMedia.Owner.Username
	URLs := instagramPost.URLs()

	return URLs, username, htmlRequest.Cookies(), nil
}
